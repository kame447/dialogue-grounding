// v2 participant chat behaves like an ordinary chat app (E1, 2026-10-19):
// bottom-anchored log, own send jumps, scrolled-up readers get a pill instead of
// a jump, the AI's typing dots are a transient bubble at the end of the log
// (Issue #170), and the composer survives keyboards.
// DOM-only fixture with a clamped scroll model; synthetic stimuli; no network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const web = new URL("../dialogue-model/runtime/web/", import.meta.url);
const [script, html, css] = await Promise.all(["app.js", "index.html", "style.css"].map((name) => readFile(new URL(name, web), "utf8")));

type Handler = (event: FakeEvent) => void;
type FakeEvent = { target: Element; prevented: boolean; preventDefault(): void; [key: string]: unknown };
const MESSAGE_PX = 100;
class Element {
  tagName: string; children: Element[] = []; handlers: Record<string, Handler[]> = {}; attributes: Record<string, string> = {};
  value = ""; _text = ""; className = ""; disabled = false; open = false; hidden = false; focused = false; parentNode: Element | null = null;
  clientHeight = 400; scrollLog: number[] = []; #scrollTop = 0;
  style = { values: {} as Record<string, string>, setProperty(name: string, value: string) { this.values[name] = value; } };
  constructor(tag: string) { this.tagName = tag; }
  // Browsers clamp scroll offsets; scrollTo/scrollTop past the end lands at the end.
  get scrollHeight() { return this.children.length * MESSAGE_PX; }
  get scrollTop() { return this.#scrollTop; }
  set scrollTop(value: number) { this.#scrollTop = Math.max(0, Math.min(value, Math.max(0, this.scrollHeight - this.clientHeight))); this.scrollLog.push(this.#scrollTop); }
  get atBottom() { return this.scrollTop === Math.max(0, this.scrollHeight - this.clientHeight); }
  set textContent(value: string) { this._text = String(value); this.children = []; }
  get textContent(): string { return this._text + this.children.map((child) => child.textContent).join(""); }
  append(...children: Element[]) { for (const child of children) child.parentNode = this; this.children.push(...children); }
  replaceChildren(...children: Element[]) { this._text = ""; this.children = [...children]; this.scrollTop = 0; }
  // Removing the last bubble shortens the log; the browser then clamps the offset.
  remove() {
    const parent = this.parentNode;
    if (!parent) return;
    parent.children = parent.children.filter((child) => child !== this); this.parentNode = null;
    parent.scrollTop = parent.scrollTop;
  }
  setAttribute(name: string, value: unknown) { this.attributes[name] = String(value); if (name === "hidden") this.hidden = true; }
  getAttribute(name: string) { return this.attributes[name] ?? null; }
  get elements() { return Object.fromEntries(this.querySelectorAll("input,select,textarea").map((node) => [node.getAttribute("name"), node])); }
  querySelectorAll(selector: string): Element[] {
    const matches = (child: Element) => selector.split(",").some((part) => {
      const match = part.match(/^([\w-]+)(?:\[([\w-]+)="([^"]*)"\])?$/u);
      return Boolean(match) && child.tagName === match![1] && (!match![2] || child.getAttribute(match![2]) === match![3]);
    });
    return this.children.flatMap((child) => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  addEventListener(type: string, handler: Handler) { (this.handlers[type] ??= []).push(handler); }
  fire(type: string, fields: Record<string, unknown> = {}) {
    const event: FakeEvent = { target: this, prevented: false, preventDefault() { this.prevented = true; }, ...fields };
    for (const handler of this.handlers[type] ?? []) handler(event);
    return event;
  }
  focus() { this.focused = true; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  scrollTo({ top }: { top: number }) { this.scrollTop = top; }
  getBBox() { return { x: 100, y: 150, width: 130, height: 180 }; }
}
function makeDOM() {
  const root = new Element("document"), stack = [root], ids: Record<string, Element> = {};
  for (const token of html.matchAll(/<\/?([\w-]+)\b([^>]*?)>/gu)) {
    const [, tag, rest] = token;
    if (token[0].startsWith("</")) { if (stack.at(-1)?.tagName === tag) stack.pop(); continue; }
    const node = new Element(tag);
    for (const [, name, quoted, unquoted] of rest.matchAll(/([\w-]+)(?:="([^"]*)"|=([^\s]+))?/gu)) node.setAttribute(name, quoted ?? unquoted ?? "");
    node.value = node.getAttribute("value") ?? "";
    const id = node.getAttribute("id");
    if (id) ids[id] = node;
    stack.at(-1)!.append(node);
    if (!["input", "meta", "link", "br"].includes(tag)) stack.push(node);
  }
  return { root, ids };
}
type ChatEvent = { id: string; speaker: string; text: string; clientId?: string };
type Trial = { version: number; sessionId: string; submitted: boolean; aiStatus: string; recovering?: boolean; replyPending?: boolean; busy?: boolean; events: ChatEvent[]; scene: unknown };
function trial(count = 1): Trial {
  const events = Array.from({ length: count }, (_, i) => ({ id: "event-" + (i + 1), speaker: i % 2 ? "human" : "ai", text: "公開の発話" + i }));
  return { version: 2, sessionId: "trial-private", submitted: false, aiStatus: "idle", events, scene: {
    width: 1200, height: 800, shapes: ["s-a", "s-b", "s-c", "s-d", "s-e", "s-f"].map((id, i) => ({ id, path: `M ${100 + i * 140} 100 l 60 80 l -40 90 Z`, centroid: { x: 140 + i * 140, y: 200 } })),
  } };
}
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
type Options = { visualViewport?: Element & { height: number }; random?: () => number };
async function ui(initial: Trial, options: Options = {}) {
  const { ids: e } = makeDOM();
  let timerId = 0, now = 10000, clientSequence = 0;
  const state = { trial: initial };
  const timers = new Map<number, { callback: () => void; delay: number; at: number }>();
  const calls: { path: string; method: string }[] = [];
  const observers: (() => void)[] = [];
  const documentElement = new Element("html");
  runInNewContext(script, {
    Math: Object.create(Math, { random: { value: options.random ?? (() => 0.5) } }),
    Date: class extends Date { static now() { return now; } },
    crypto: { randomUUID: () => "client-" + ++clientSequence },
    document: { documentElement, getElementById: (id: string) => e[id], createElement: (tag: string) => new Element(tag), createElementNS: (_: string, tag: string) => new Element(tag) },
    visualViewport: options.visualViewport,
    ResizeObserver: class { callback: () => void; constructor(callback: () => void) { this.callback = callback; observers.push(callback); } observe() {} },
    setTimeout: (callback: () => void, delay: number) => { timers.set(++timerId, { callback, delay, at: now + delay }); return timerId; },
    clearTimeout: (id: number) => timers.delete(id),
    fetch: async (path: string, request?: { body?: string; method?: string }) => {
      calls.push({ path, method: request?.method ?? "GET" });
      const body = request?.body ? JSON.parse(request.body) : undefined;
      let value: unknown = state;
      if (path === "/api/message") {
        const eventId = "event-" + (state.trial.events.length + 1);
        state.trial.events.push({ id: eventId, speaker: "human", text: body.text, clientId: body.clientId });
        state.trial.aiStatus = "thinking";
        if (state.trial.replyPending !== undefined) state.trial.replyPending = true;
        value = { eventId, ...state };
      }
      return { ok: true, status: path === "/api/message" ? 202 : 200, json: async () => structuredClone(value) };
    },
  });
  await tick();
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const timer = [...timers].filter(([, entry]) => entry.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!timer) break;
      timers.delete(timer[0]); now = timer[1].at; timer[1].callback(); await tick();
    }
    now = until;
  };
  const poll = async () => {
    const timer = [...timers].filter(([, entry]) => entry.delay === 700 || entry.delay === 2000).sort((a, b) => a[1].at - b[1].at)[0];
    assert.ok(timer, "a state refresh is scheduled");
    await advance(timer[1].at - now);
  };
  const arrive = async (text: string) => {
    state.trial.events.push({ id: "ai-" + state.trial.events.length, speaker: "ai", text });
    state.trial.aiStatus = "idle"; await poll();
  };
  const scrollUp = (top = 0) => { e.history.scrollTop = top; e.history.fire("scroll"); };
  const resize = () => observers.forEach((callback) => callback());
  return { e, state, calls, advance, poll, arrive, scrollUp, resize, documentElement };
}
const send = (e: Record<string, Element>, text: string) => { e.utterance.value = text; e.chat.fire("submit"); };
const isTyping = (node?: Element) => node?.className === "ai typing-message";
const typing = (e: Record<string, Element>) => e.history.children.filter((node) => isTyping(node));
const typingShown = (e: Record<string, Element>) => isTyping(e.history.children.at(-1));
const bodyOf = (node?: Element) => node?.querySelectorAll("p")[0]?.textContent;
const ancestorsOf = (target: string) => {
  const { root } = makeDOM(), path: string[] = [];
  const visit = (node: Element, trail: string[]): boolean => {
    if (node.getAttribute("id") === target) { path.push(...trail); return true; }
    return node.children.some((child) => visit(child, [...trail, node.getAttribute("id") ?? node.getAttribute("class") ?? node.tagName]));
  };
  visit(root, []); return path;
};

test("participant-facing chat labels are neutral without changing the recorded speaker", async () => {
  const { e, state, arrive } = await ui(trial(0));
  await arrive("こんにちは。");
  assert.equal(e.history.children.at(-1)?.querySelectorAll("strong")[0]?.textContent, "相手");
  assert.equal(state.trial.events.at(-1)?.speaker, "ai");
  send(e, "こんにちは。");
  const own = e.history.children.find(node => bodyOf(node) === "こんにちは。" && node.className.startsWith("human"));
  assert.equal(own?.querySelectorAll("strong")[0]?.textContent, "あなた");
  assert.match(html, /aria-label="対話相手との会話履歴"/u);
  assert.match(html, /この入力は対話相手には見えません。/u);
  assert.doesNotMatch(html, /AI/u);
  assert.match(css, /content:"相手と会話して、図形の名前を一緒に決めましょう。"/u);
});

test("load and reload start at the bottom of a long log", async () => {
  for (let reload = 0; reload < 2; reload++) {
    const { e } = await ui(trial(40));
    assert.equal(e.history.children.length, 40);
    assert.ok(e.history.atBottom, "the newest message is visible on load");
    assert.equal(e["new-messages"].hidden, true);
  }
});

test("following reader: every new message (AI, own, scripted opening) keeps the bottom and pushes history up", async () => {
  const { e, arrive } = await ui(trial(10));
  await arrive("AIの新着");
  assert.ok(e.history.atBottom); assert.equal(e["new-messages"].hidden, true);
  send(e, "自分の発話");
  assert.ok(e.history.atBottom, "the optimistic bubble is at the bottom before acknowledgement");
  await tick(); assert.ok(e.history.atBottom);
  const empty = trial(0);
  const opening = await ui(empty);
  await opening.arrive("冒頭の発話");
  assert.equal(opening.e.history.children.length, 1);
  assert.ok(opening.e.history.atBottom);
});

test("own send and rapid sends always jump to the bottom, even from scrolled-up history", async () => {
  const { e, scrollUp, advance } = await ui(trial(30));
  scrollUp(200);
  assert.equal(e.history.scrollTop, 200);
  for (const text of ["一つ目", "二つ目", "三つ目"]) { send(e, text); assert.ok(e.history.atBottom, text + " is visible after sending"); }
  await tick();
  assert.ok(e.history.atBottom);
  assert.equal(e.history.children.length, 33, "no immediate indicator");
  await advance(1000);
  assert.equal(e.history.children.length, 34, "rapid sends are kept once each, then the AI's typing bubble");
  assert.ok(typingShown(e));
  assert.equal(e["new-messages"].hidden, true);
});

test("scrolled-up reader is never moved by arrivals; a pill appears, tapping it resumes following", async () => {
  const { e, arrive, scrollUp } = await ui(trial(30));
  scrollUp(500);
  await arrive("読んでいる間の新着");
  assert.equal(e.history.scrollTop, 500, "no forced jump");
  assert.equal(e["new-messages"].hidden, false);
  assert.match(html, /<button id="new-messages" type="button" class="new-messages" hidden><span aria-hidden="true">↓<\/span> 新しいメッセージ<\/button>/u);
  assert.equal(e["new-messages"].getAttribute("type"), "button");
  await arrive("さらに新着");
  assert.equal(e.history.scrollTop, 500);
  e["new-messages"].fire("click");
  assert.ok(e.history.atBottom); assert.equal(e["new-messages"].hidden, true);
  assert.equal(e.history.focused, true, "focus moves to the log, not the hidden pill or the keyboard");
  await arrive("追従再開後の新着");
  assert.ok(e.history.atBottom, "following resumed");
});

test("returning to the bottom by scrolling resumes following and hides the pill", async () => {
  const { e, arrive, scrollUp } = await ui(trial(30));
  scrollUp(100); await arrive("新着");
  assert.equal(e["new-messages"].hidden, false);
  scrollUp(e.history.scrollHeight);
  assert.equal(e["new-messages"].hidden, true);
  await arrive("次の新着");
  assert.ok(e.history.atBottom);
  scrollUp(e.history.scrollHeight - e.history.clientHeight - 30);
  await arrive("ほぼ末尾で届いた新着");
  assert.ok(e.history.atBottom, "a few pixels short of the end still counts as following");
});

test("a scrolled-up reader with no new arrivals sees no pill; acknowledgement of their own message is not 'new'", async () => {
  const { e, poll, scrollUp } = await ui(trial(30));
  send(e, "送った発話");
  scrollUp(0);
  await tick(); await poll();
  assert.equal(e.history.scrollTop, 0);
  assert.equal(e["new-messages"].hidden, true, "reconciling a pending bubble into the public log is not a new message");
});

// Issue #170 (2026-11-20): the dots left the composer for the log, as the AI's
// provisional message. The waiting notice stays beside the composer.
test("typing dots are a transient AI bubble at the end of the log; status, reduced motion and passive recovery hold", async () => {
  assert.doesNotMatch(html, /typing|composer-status/u, "no dots and no reserved dots row in the composer");
  assert.doesNotMatch(css, /composer-status/u);
  assert.ok(ancestorsOf("chat-recovery").includes("chat"), "error/stall recovery stays beside the composer");
  const { e, state, poll, arrive, advance } = await ui(trial(5));
  assert.equal(typing(e).length, 0);
  send(e, "質問");
  assert.equal(typing(e).length, 0);
  assert.equal(e["chat-status"].textContent, "");
  await tick(); await advance(999);
  assert.equal(typing(e).length, 0, "acknowledgements and polls do not show dots early");
  await advance(1);
  const bubble = e.history.children.at(-1)!;
  assert.ok(isTyping(bubble), "the dots are the newest bubble, on the AI side");
  assert.equal(bodyOf(e.history.children.at(-2)), "質問");
  assert.equal(bubble.textContent, "相手", "labelled like every AI message; the dots carry no text");
  assert.equal(bubble.querySelectorAll("span").length, 3);
  assert.equal(bubble.getAttribute("aria-hidden"), "true", "#chat-status announces the wait instead");
  assert.equal(e["chat-status"].textContent, "相手の返答を待っています");
  assert.ok(e.history.atBottom);
  await tick(); await poll();
  assert.equal(typing(e).length, 1, "one bubble across acknowledgement and polling");
  assert.ok(typingShown(e));
  state.trial.aiStatus = "error"; await poll();
  assert.equal(typing(e).length, 0, "dots stop on error");
  assert.ok(e.history.atBottom);
  assert.equal(e["chat-recovery"].hidden, false);
  assert.equal(e["chat-recovery-message"].textContent, "応答を待っています。この画面のままお待ちください。");
  assert.equal(e["chat-status"].getAttribute("aria-live"), "polite");
  assert.equal(e["chat-status"].textContent, e["chat-recovery-message"].textContent);
  await arrive("返答");
  assert.equal(typing(e).length, 0);
  assert.equal(e["chat-recovery"].hidden, true);
  assert.equal(e["chat-status"].textContent, "");
  assert.ok(e.history.atBottom);
  assert.equal(bodyOf(e.history.children.at(-1)), "返答");
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.typing-indicator span\{animation:none\}/u);
});

test("a published reply ends typing even while private work continues; a new message restores it", async () => {
  const { e, state, poll, advance } = await ui({ ...trial(1), replyPending: false });
  send(e, "質問"); await tick(); await advance(1000);
  assert.ok(typingShown(e));
  state.trial.events.push({ id: "reply-1", speaker: "ai", text: "返答" });
  state.trial.replyPending = false;
  state.trial.busy = true;
  await poll();
  assert.equal(bodyOf(e.history.children.at(-1)), "返答");
  assert.equal(typing(e).length, 0);
  assert.equal(e["chat-status"].textContent, "");
  assert.equal(e["finish-conversation"].disabled, true, "private work must still settle before submission");
  await poll();
  assert.equal(typing(e).length, 0, "polling must not restore the dots");
  state.trial.recovering = true;
  await poll();
  assert.equal(typing(e).length, 0, "private recovery is not a new reply");
  send(e, "次の質問");
  assert.equal(typing(e).length, 0, "a new reply starts a fresh delay");
  await tick(); await advance(999);
  assert.equal(typing(e).length, 0);
  await advance(1);
  assert.ok(typingShown(e), "a queued human message still awaits a reply");
  state.trial.events.push({ id: "reply-2", speaker: "ai", text: "次の返答" });
  state.trial.replyPending = false;
  await poll();
  assert.equal(bodyOf(e.history.children.at(-1)), "次の返答");
  assert.equal(typing(e).length, 0);
});

test("an occasional typing pause occurs only once, survives polls and keeps accessible wait stable", async () => {
  for (const [random, visible, pause] of [[0, 4000, 500], [0.999999, 7000, 1000]]) {
    const values = [0.299999, random, random];
    let draws = 0;
    const { e, advance, scrollUp, arrive } = await ui(trial(30), { random: () => values[draws++] ?? 0 });
    send(e, "長い質問"); await tick(); await advance(1000);
    assert.ok(typingShown(e));
    assert.equal(draws, 2, "eligibility and visible duration are sampled once");
    scrollUp(500);
    await advance(visible - 1);
    assert.ok(typingShown(e));
    assert.equal(draws, 2, "polls do not resample");
    await advance(1);
    assert.equal(typing(e).length, 0);
    assert.equal(e["chat-status"].textContent, "相手の返答を待っています");
    assert.equal(e.history.scrollTop, 500);
    assert.equal(e["new-messages"].hidden, true);
    await advance(pause - 1);
    assert.equal(typing(e).length, 0);
    await advance(1);
    assert.ok(typingShown(e));
    await advance(20000);
    assert.ok(typingShown(e), "no repeated pause within the same reply");
    assert.equal(draws, 3);
    assert.equal(e.history.scrollTop, 500);
    await arrive("返答");
    await advance(8000);
    assert.equal(typing(e).length, 0);
    assert.equal(bodyOf(e.history.children.at(-1)), "返答");
  }
});

test("most replies have no visual pause, even for a long wait", async () => {
  for (const value of [0.3, 0.999999]) {
    let draws = 0;
    const { e, advance, arrive } = await ui(trial(1), { random: () => { draws++; return value; } });
    send(e, "質問"); await tick(); await advance(1000);
    assert.ok(typingShown(e));
    for (let i = 0; i < 100; i++) {
      await advance(400);
      assert.ok(typingShown(e));
    }
    assert.equal(draws, 1, "no more draws during a non-pausing wait");
    await arrive("返答");
    assert.equal(typing(e).length, 0);
  }
});

test("pause eligibility is sampled anew for each reply", async () => {
  const values = [0.9, 0.1, 0, 0];
  let draws = 0;
  const { e, advance, arrive } = await ui(trial(1), { random: () => values[draws++] ?? 0.9 });
  send(e, "質問"); await tick(); await advance(6000);
  assert.ok(typingShown(e));
  await arrive("一つ目の返答");
  send(e, "次の質問"); await tick(); await advance(5000);
  assert.equal(typing(e).length, 0);
  await advance(500);
  assert.ok(typingShown(e));
  assert.equal(draws, 4);
});

test("a reply received during a visual pause is displayed immediately and cancels the pause", async () => {
  const values = [0.1, 0, 0.999999];
  let draws = 0;
  const { e, state, advance, poll } = await ui({ ...trial(1), replyPending: false }, { random: () => values[draws++] ?? 0 });
  send(e, "質問"); await tick(); await advance(5000);
  assert.equal(typing(e).length, 0);
  assert.equal(e["chat-status"].textContent, "相手の返答を待っています");
  state.trial.events.push({ id: "reply-during-pause", speaker: "ai", text: "返答" });
  state.trial.replyPending = false;
  state.trial.busy = true;
  await poll();
  assert.equal(draws, 3, "reply arrived before the pause expired");
  assert.equal(bodyOf(e.history.children.at(-1)), "返答");
  await advance(8000);
  assert.equal(typing(e).length, 0, "private work does not revive the cancelled phase");
  assert.equal(e["chat-status"].textContent, "");
});

test("a quick reply cancels the indicator deadline without delaying the message", async () => {
  const { e, calls, advance, arrive } = await ui(trial(1));
  send(e, "短い質問"); await tick();
  assert.ok(calls.some(({ path, method }) => path === "/api/message" && method === "POST"));
  assert.equal(typing(e).length, 0);
  await arrive("すぐ届いた返答");
  assert.equal(bodyOf(e.history.children.at(-1)), "すぐ届いた返答");
  await advance(1000);
  assert.equal(typing(e).length, 0, "the old timer must not flash after the reply");
});

test("a trial switch during the delay cancels the previous trial's indicator", async () => {
  const { e, state, advance, poll } = await ui(trial(1));
  send(e, "質問"); await tick();
  state.trial = { ...trial(2), sessionId: "next-trial" };
  await poll(); await advance(1000);
  assert.equal(typing(e).length, 0);
  assert.equal(e.history.children.length, 2);
});

test("a long delay in private work does not announce a new reply", async () => {
  const { e, advance } = await ui({ ...trial(1), aiStatus: "thinking", busy: true, replyPending: false });
  await advance(60001);
  assert.equal(typing(e).length, 0);
  assert.match(e["chat-status"].textContent, /会話の記録の処理に時間がかかっています/u);
});

test("the typing bubble keeps a following reader at the bottom and never moves or alerts a scrolled-up reader", async () => {
  const { e, state, poll, arrive, scrollUp, advance } = await ui(trial(30));
  state.trial.aiStatus = "thinking"; await poll(); await advance(1000);
  assert.ok(typingShown(e)); assert.ok(e.history.atBottom, "a following reader sees the bubble appear");
  await arrive("一つ目の返答");
  assert.equal(typing(e).length, 0);
  assert.equal(e.history.children.length, 31, "the reply replaces the bubble; the bubble is never kept as a message");
  assert.ok(e.history.atBottom);
  scrollUp(500);
  state.trial.aiStatus = "thinking"; await poll(); await advance(1000);
  assert.ok(typingShown(e));
  assert.equal(e.history.scrollTop, 500, "a reader who scrolled up is not moved");
  assert.equal(e["new-messages"].hidden, true, "the bubble is not a new message");
  await arrive("二つ目の返答");
  assert.equal(e.history.scrollTop, 500);
  assert.equal(e["new-messages"].hidden, false, "the reply is");
  e["new-messages"].fire("click");
  assert.ok(e.history.atBottom);
  assert.equal(bodyOf(e.history.children.at(-1)), "二つ目の返答");
});

test("the typing bubble lasts only as long as the wait: stage switches, a new trial and submission", async () => {
  const { e, state, poll, arrive, advance } = await ui(trial(30));
  send(e, "質問"); await tick(); await advance(1000);
  e["finish-conversation"].fire("click"); e["back-to-chat"].fire("click");
  assert.ok(typingShown(e), "still waiting after a stage round trip"); assert.ok(e.history.atBottom);
  e["finish-conversation"].fire("click"); await arrive("名前段階中の返答"); e["back-to-chat"].fire("click");
  assert.equal(typing(e).length, 0, "the reply replaced the bubble while the log was hidden");
  assert.equal(bodyOf(e.history.children.at(-1)), "名前段階中の返答");
  state.trial.aiStatus = "thinking"; await poll(); await advance(1000); assert.ok(typingShown(e));
  state.trial = { ...trial(2), sessionId: "next-trial" }; await poll();
  assert.equal(typing(e).length, 0, "a new trial starts without the old bubble");
  assert.equal(e.history.children.length, 2);
  state.trial.aiStatus = "thinking"; await poll(); await advance(1000); assert.ok(typingShown(e));
  state.trial.submitted = true; await poll();
  assert.equal(typing(e).length, 0, "a submitted trial's read-only log shows no bubble, even while the AI is busy");
});

test("composer stays at the bottom: transcript flexes, composer never shrinks; phone layout fits the visual viewport", async () => {
  assert.match(css, /#chat\{flex-shrink:0/u);
  assert.match(css, /#history\{[^}]*flex:1;min-height:0;overflow-y:auto/u);
  assert.doesNotMatch(css.match(/#history\{[^}]*\}/u)![0], /scroll-behavior:smooth/u, "jumps are instant; a smooth jump would unfollow mid-animation");
  assert.match(html, /interactive-widget=resizes-content/u, "Android keyboards shrink the layout, so dvh shrinks the log");
  assert.match(css, /main:has\(#trial:not\(\[hidden\]\) #conversation-stage:not\(\[hidden\]\)\)\{max-height:var\(--viewport-height,100dvh\)\}/u);
  assert.match(css, /@media\(max-width:760px\) and \(max-height:300px\)\{\nmain:has\(#trial:not\(\[hidden\]\) #conversation-stage:not\(\[hidden\]\)\) \.topbar\{display:none\}\n\}/u,
    "a landscape phone with the keyboard up drops only the step bar");
  const viewport = Object.assign(new Element("viewport"), { height: 844 });
  const { e, documentElement, arrive } = await ui(trial(30), { visualViewport: viewport });
  assert.equal(documentElement.style.values["--viewport-height"], "844px");
  await arrive("キーボード前");
  viewport.height = 512.4; e.history.clientHeight = 150; viewport.fire("resize");
  assert.equal(documentElement.style.values["--viewport-height"], "512px");
  assert.ok(e.history.atBottom, "opening the keyboard keeps a following reader at the bottom");
  Object.assign(viewport, { scale: 2, height: 300 }); viewport.fire("resize");
  assert.equal(documentElement.style.values["--viewport-height"], "512px", "pinch zoom does not shrink the layout");
  Object.assign(viewport, { scale: 1, height: 844 }); viewport.fire("resize");
  assert.equal(documentElement.style.values["--viewport-height"], "844px");
});

test("automatic recovery is announced beside the composer and a state read shows the reply without moving the reader", async () => {
  const initial = { ...trial(30), aiStatus: "thinking", recovering: true };
  const { e, state, calls, advance, arrive, scrollUp } = await ui(initial);
  const before = calls.length;
  scrollUp(500);
  assert.equal(e["chat-recovery"].hidden, true);
  assert.equal(e["finish-conversation"].disabled, true);
  await advance(60_000);
  assert.equal(e["chat-recovery"].hidden, false);
  assert.equal(e["chat-recovery-message"].textContent, "応答に時間がかかっています。自動で再試行しています。入力した内容は保持されています。");
  assert.equal(e["chat-status"].textContent, e["chat-recovery-message"].textContent);
  assert.equal(typing(e).length, 0);
  assert.equal(e.history.scrollTop, 500);
  assert.equal(e["new-messages"].hidden, true);
  state.trial.recovering = false;
  await arrive("回復後の返答");
  assert.equal(e["chat-recovery"].hidden, true);
  assert.equal(e["chat-status"].textContent, "");
  assert.equal(e["finish-conversation"].disabled, false);
  assert.equal(bodyOf(e.history.children.at(-1)), "回復後の返答");
  assert.equal(e.history.scrollTop, 500);
  assert.equal(e["new-messages"].hidden, false);
  assert.ok(calls.length > before);
  for (const call of calls.slice(before)) assert.deepEqual(call, { path: "/api/state", method: "GET" });
});

test("a shrinking log keeps followers at the bottom but never moves a scrolled-up reader", async () => {
  const { e, resize, scrollUp } = await ui(trial(30));
  e.history.clientHeight = 200; resize();
  assert.ok(e.history.atBottom);
  scrollUp(300); e.history.clientHeight = 120; resize();
  assert.equal(e.history.scrollTop, 300);
});

test("Shift+Enter stays a newline (IME safe) and names stage round trip returns to the bottom", async () => {
  const { e, arrive, scrollUp } = await ui(trial(30));
  e.utterance.value = "一行目";
  for (const fields of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) assert.equal(e.utterance.fire("keydown", { key: "Enter", ...fields }).prevented, false);
  scrollUp(0);
  e["finish-conversation"].fire("click");
  assert.equal(e["conversation-stage"].hidden, true);
  assert.equal(e["new-messages"].hidden, true);
  await arrive("名前段階中の新着");
  e["back-to-chat"].fire("click");
  assert.equal(e["conversation-stage"].hidden, false);
  assert.ok(e.history.atBottom, "coming back shows the newest message");
  assert.equal(e["new-messages"].hidden, true);
});
