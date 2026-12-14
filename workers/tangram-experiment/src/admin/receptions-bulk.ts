// Self-hosted script for bulk approval and bulk force-end on /admin/receptions (served as /admin/receptions-bulk.js).
// It adds no API: each selected reception is sent, one at a time, to the same single-reception POST the row form uses
// (same origin, same admin credentials, Accept: application/json), with the revision, protocol version and confirmation
// the row was shown with. Nothing is resent automatically; a reply that cannot be read is "unknown" and stops the run.
// Selected rows hold a checked box, so the live update keeps them exactly as shown until the run ends.

/** A write that takes longer than this is reported as unknown (it may still have happened). */
export const BULK_REQUEST_TIMEOUT_MS = 30000;

/** Rendered only on the live list; the script shows it. Static text only. */
export const RECEPTION_BULK_PANEL = `<section id="reception-bulk" aria-label="一括操作" data-stage="idle" hidden>
<div data-part="idle" class="actions"><button type="button" data-start="approve">一括許可</button><button type="button" data-start="force-end">一括強制終了</button></div>
<div data-part="select" class="actions" hidden><strong data-text="title"></strong><span data-text="count"></span><button type="button" data-do="all">すべて選択</button><button type="button" data-do="none">選択を解除</button><button type="button" class="primary" data-do="review">確認へ進む</button><button type="button" data-do="exit">やめる</button></div>
<p data-text="problem" class="bad" role="alert"></p>
<div data-part="review" hidden><p data-text="lead"></p>
<label data-part="shared">条件順序（まとめて指定） <select data-field="shared"></select></label>
<ol data-part="items"></ol>
<label data-part="typed">確認（<span data-text="expected"></span> を入力） <input data-field="typed" autocomplete="off" inputmode="numeric"></label>
<p data-text="hint" class="muted"></p>
<div data-part="controls" class="actions"><button type="button" data-do="run"></button><button type="button" data-do="back">戻る</button></div>
<p data-text="progress" role="status"></p>
<div data-part="result" hidden><p data-text="advice"></p><div class="actions"><button type="button" data-do="close">閉じる</button></div></div></div>
</section>`;

export const RECEPTIONS_BULK_JS = `(function () {
  'use strict';
  var panel = document.getElementById('reception-bulk');
  var root = document.getElementById('reception-list');
  if (!panel || !root || typeof fetch !== 'function' || typeof URLSearchParams !== 'function') return;
  var VERB = { approve: '許可', 'force-end': '強制終了' };
  var FIELDS = { approve: ['expectedRevision', 'protocolId', 'protocolRevision', 'protocolSha256'], 'force-end': ['expectedRevision'] };
  // Only these concern a single reception; any other refusal would repeat for the rest, so the run stops there.
  var PER_RECEPTION = { conflict: true, not_found: true };
  var REASONS = {
    conflict: '受付の状態が変わりました', not_found: '受付が見つかりません', invalid_confirmation: '確認の番号が一致しません',
    invalid_order: '条件順序を確認できません', invalid_request: '送信内容を確認できません', protocol_changed: '設定が変わりました',
    protocol_unconfigured: 'プロトコルが未設定です', reception_closed: '受付を使わない設定です',
    protocol_legacy_figures: '現在の設定は旧方式です', prepared_observations_unavailable: '初回観察メモの準備が完了していません'
  };
  var ADVICE = {
    unknown: '結果を確認できない受付があるため、残りは送っていません。一覧で状態を確かめてから、必要なら選び直してください。',
    busy: 'アクセスが集中したため、残りは送っていません。1分ほど待ってから選び直してください。',
    auth: '認証が切れたか操作が許可されなかったため、残りは送っていません。ページを開き直してください。',
    refused: '残りの受付も同じ理由で処理できないため、送っていません。'
  };
  var mode = null, stage = 'idle', items = [];

  function one(selector) { return panel.querySelector(selector); }
  function part(name) { return one('[data-part="' + name + '"]'); }
  function text(name) { return one('[data-text="' + name + '"]'); }
  function field(name) { return one('[data-field="' + name + '"]'); }
  function action(name) { return one('[data-do="' + name + '"]'); }
  function rows() { return Array.prototype.slice.call(root.querySelectorAll('tr[data-id]')); }
  // The selection boxes of one action, in page order; a row has one only when the server offered that action for it.
  function boxes(kind) {
    var found = [];
    rows().forEach(function (row) {
      var label = row.querySelector('label[data-pick="' + kind + '"]'), box = label && label.querySelector('input');
      if (box) found.push({ row: row, box: box });
    });
    return found;
  }
  function chosen() { return boxes(mode).filter(function (entry) { return entry.box.checked; }); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function mark(entry, on) { entry.box.checked = on; entry.row.classList.toggle('picked', on); }

  function setStage(next) {
    stage = next;
    panel.setAttribute('data-stage', next);
    part('idle').hidden = next !== 'idle';
    part('select').hidden = next !== 'select';
    part('review').hidden = next === 'idle' || next === 'select';
    part('controls').hidden = next !== 'review';
    part('result').hidden = next !== 'done';
    part('shared').hidden = next !== 'review' || mode !== 'approve';
    part('typed').hidden = next !== 'review' || mode !== 'force-end';
    // Boxes are shown only while choosing; afterwards the selected rows stay highlighted and kept as shown.
    if (next === 'select') root.setAttribute('data-bulk', mode); else root.removeAttribute('data-bulk');
    update();
  }
  function update() {
    if (stage === 'idle') {
      one('[data-start="approve"]').disabled = boxes('approve').length === 0;
      one('[data-start="force-end"]').disabled = boxes('force-end').length === 0;
    } else if (stage === 'select') {
      var all = boxes(mode), picked = all.filter(function (entry) { return entry.box.checked; }).length;
      text('count').textContent = all.length + '件中 ' + picked + '件を選択';
      action('review').disabled = picked === 0;
    }
  }

  function start(kind) {
    mode = kind;
    boxes('approve').concat(boxes('force-end')).forEach(function (entry) { mark(entry, false); });
    text('title').textContent = '一括' + VERB[kind];
    text('problem').textContent = '';
    setStage('select');
  }
  function exit() {
    boxes(mode).forEach(function (entry) { mark(entry, false); });
    mode = null;
    setStage('idle');
  }
  function option(value, label) {
    var node = document.createElement('option');
    node.setAttribute('value', value); node.value = value; node.textContent = label;
    return node;
  }
  function orderSelect(orders) {
    var select = document.createElement('select');
    select.appendChild(option('', '選んでください'));
    orders.forEach(function (order) { select.appendChild(option(order[0], order[1])); });
    select.value = '';
    return select;
  }

  // The frozen request for each selected row, taken from the form the server rendered for it.
  function review() {
    var picked = chosen(), list = [], identity = null, orders = null, problem = '';
    picked.forEach(function (entry) {
      var form = entry.row.querySelector('form[action$="/' + mode + '"]');
      var item = { id: entry.row.getAttribute('data-id'), label: entry.box.getAttribute('data-confirm') || '', entry: entry, fields: {} };
      if (!form || !item.id || !item.label) { problem = '選んだ受付の表示を確認できません。選択を解除して選び直してください。'; return; }
      FIELDS[mode].forEach(function (name) {
        var input = form.querySelector('input[name="' + name + '"]');
        item.fields[name] = input ? input.getAttribute('value') || '' : '';
      });
      if (mode === 'approve') {
        var profile = form.querySelector('input[name="dialogueProfileRevision"]');
        item.profileLabel = profile && profile.getAttribute('data-profile-label');
        if (!item.profileLabel || !profile.getAttribute('value')) {
          problem = '選んだ受付の表示を確認できません。選択を解除して選び直してください。'; return;
        }
        item.fields.dialogueProfileRevision = profile.getAttribute('value');
        var own = Array.prototype.slice.call(form.querySelectorAll('option')).filter(function (node) { return node.getAttribute('value') !== ''; })
          .map(function (node) { return [node.getAttribute('value'), node.textContent]; });
        var key = JSON.stringify([item.fields.protocolId, item.fields.protocolRevision, item.fields.protocolSha256, item.fields.dialogueProfileRevision, item.profileLabel, own]);
        // All selected rows must share the displayed protocol and dialogue settings.
        if (identity === null) { identity = key; orders = own; }
        else if (identity !== key) problem = '選んだ受付の設定の版が異なります。選択を解除し、一覧の更新を待ってから選び直してください。';
      }
      list.push(item);
    });
    text('problem').textContent = problem;
    if (problem || !list.length) return;
    items = list;
    var holder = part('items');
    clear(holder);
    items.forEach(function (item) {
      var row = document.createElement('li'), name = document.createElement('span');
      name.textContent = item.label; row.appendChild(name);
      if (mode === 'approve') {
        item.select = orderSelect(orders);
        item.select.setAttribute('aria-label', item.label + ' の条件順序');
        row.appendChild(item.select);
      }
      item.status = document.createElement('span');
      row.appendChild(item.status);
      holder.appendChild(row);
    });
    var shared = field('shared');
    clear(shared);
    if (mode === 'approve') {
      shared.appendChild(option('', '選んでください'));
      orders.forEach(function (order) { shared.appendChild(option(order[0], order[1])); });
      shared.value = '';
      text('lead').textContent = '次の' + items.length + '件を、プロトコル revision ' + items[0].fields.protocolRevision +
        '、' + items[0].profileLabel + '（revision ' + items[0].fields.dialogueProfileRevision + '）で許可します。';
    } else {
      text('lead').textContent = '次の' + items.length + '件を強制終了します。進行中の試行を終了し、残りの開始を止めます。';
      text('expected').textContent = String(items.length);
    }
    field('typed').value = '';
    text('progress').textContent = '';
    var run = action('run');
    run.textContent = items.length + '件を' + VERB[mode] + 'する';
    run.className = mode === 'approve' ? 'primary' : 'danger';
    setStage('review');
    ready();
    var first = mode === 'approve' ? shared : field('typed');
    if (typeof panel.scrollIntoView === 'function') panel.scrollIntoView({ block: 'start' });
    if (typeof first.focus === 'function') first.focus();
  }
  function ready() {
    var ok, hint = '';
    if (mode === 'approve') {
      var missing = items.filter(function (item) { return item.select.value === ''; }).length, first = items[0].select.value;
      ok = missing === 0;
      hint = missing ? '条件順序が未選択：' + missing + '件' : '';
      field('shared').value = items.every(function (item) { return item.select.value === first; }) ? first : '';
    } else ok = field('typed').value.trim() === String(items.length);
    text('hint').textContent = hint;
    action('run').disabled = !ok;
  }
  function back() { items = []; clear(part('items')); setStage('select'); }

  function send(item) {
    var body = new URLSearchParams();
    Object.keys(item.fields).forEach(function (name) { body.append(name, item.fields[name]); });
    if (mode === 'approve') body.append('order', item.order);
    body.append('confirm', item.label);
    var options = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(), credentials: 'same-origin', cache: 'no-store', redirect: 'error' };
    var controller = typeof AbortController === 'function' ? new AbortController() : null, timeout = null;
    if (controller) options.signal = controller.signal;
    var expired = new Promise(function (resolve, reject) {
      timeout = setTimeout(function () { if (controller) controller.abort(); reject(new Error('timeout')); }, ${BULK_REQUEST_TIMEOUT_MS});
    });
    var reply = fetch('/admin/reception/' + encodeURIComponent(item.id) + '/' + mode, options).then(function (response) {
      var json = (response.headers.get('Content-Type') || '').split(';')[0].trim() === 'application/json';
      var read = json ? response.json() : Promise.resolve(null);
      return read.then(function (data) { return { status: response.status, data: data }; }, function () { return { status: response.status, data: null }; });
    });
    return Promise.race([reply, expired]).then(function (result) { clearTimeout(timeout); return outcome(result); },
      function () { clearTimeout(timeout); return unknown(); });
  }
  function unknown() { return { kind: 'unknown', text: '結果不明：一覧で状態を確認してください', stop: 'unknown' }; }
  function outcome(result) {
    var status = result.status, data = result.data, code = data && typeof data.error === 'string' ? data.error : '';
    if (status === 200 && data && data.ok === true) return { kind: 'done', text: VERB[mode] + 'しました', stop: '' };
    // Refused before the write: authentication, origin check or the admin rate limit.
    if (status === 401 || status === 403) return { kind: 'failed', text: '失敗：認証が切れたか、操作が許可されませんでした', stop: 'auth' };
    if (status === 429) return { kind: 'failed', text: '失敗：アクセスが集中しました', stop: 'busy' };
    if ((status === 400 || status === 404 || status === 409) && code) {
      return { kind: 'failed', text: '失敗：' + (REASONS[code] || '受け付けられませんでした'), stop: PER_RECEPTION[code] ? '' : 'refused' };
    }
    return unknown();
  }
  function run() {
    if (stage !== 'review' || action('run').disabled) return;
    items.forEach(function (item) { if (item.select) { item.order = item.select.value; item.select.disabled = true; } });
    setStage('run');
    var index = 0, stop = '';
    function next() {
      if (stop || index >= items.length) return finish(stop);
      var item = items[index++];
      text('progress').textContent = VERB[mode] + 'しています（' + index + '/' + items.length + '件）';
      item.status.textContent = '処理中…';
      send(item).then(function (result) {
        item.kind = result.kind; item.status.textContent = result.text; stop = result.stop;
        next();
      });
    }
    next();
  }
  function finish(stop) {
    var counts = { done: 0, failed: 0, unknown: 0, skipped: 0 };
    items.forEach(function (item) {
      if (!item.kind) { item.kind = 'skipped'; item.status.textContent = '未実行'; }
      counts[item.kind]++;
      // Released: the live update may now redraw the row with its new state.
      mark(item.entry, false);
    });
    var names = [['done', '成功'], ['failed', '失敗'], ['unknown', '結果不明'], ['skipped', '未実行']];
    text('progress').textContent = '終了：' + names.filter(function (name) { return name[0] === 'done' || counts[name[0]]; })
      .map(function (name) { return name[1] + ' ' + counts[name[0]] + '件'; }).join('・');
    text('advice').textContent = ADVICE[stop] || '';
    setStage('done');
    if (typeof Event === 'function') document.dispatchEvent(new Event('reception-list-refresh'));
  }
  function close() { items = []; mode = null; clear(part('items')); setStage('idle'); }

  panel.addEventListener('click', function (event) {
    var target = event.target && event.target.closest ? event.target.closest('[data-start], [data-do]') : null;
    if (!target || target.disabled) return;
    var kind = target.getAttribute('data-start'), name = target.getAttribute('data-do');
    if (kind && stage === 'idle') start(kind);
    else if (name === 'all' && stage === 'select') { boxes(mode).forEach(function (entry) { mark(entry, true); }); update(); }
    else if (name === 'none' && stage === 'select') { boxes(mode).forEach(function (entry) { mark(entry, false); }); update(); }
    else if (name === 'exit' && stage === 'select') exit();
    else if (name === 'review' && stage === 'select') review();
    else if (name === 'back' && stage === 'review') back();
    else if (name === 'run') run();
    else if (name === 'close' && stage === 'done') close();
  });
  panel.addEventListener('change', function (event) {
    if (stage !== 'review' || mode !== 'approve') return;
    var shared = field('shared');
    if (event.target === shared && shared.value !== '') items.forEach(function (item) { item.select.value = shared.value; });
    ready();
  });
  panel.addEventListener('input', function () { if (stage === 'review' && mode === 'force-end') ready(); });
  root.addEventListener('change', function (event) {
    var label = event.target && event.target.closest ? event.target.closest('label[data-pick]') : null;
    if (!label || stage !== 'select' || label.getAttribute('data-pick') !== mode) return;
    var row = label.closest('tr[data-id]');
    if (row) row.classList.toggle('picked', event.target.checked === true);
    update();
  });
  // The live list announces each redraw; counts follow it, while a review keeps the request it froze.
  document.addEventListener('reception-list-applied', update);
  window.addEventListener('beforeunload', function (event) {
    if (stage !== 'run') return;
    event.preventDefault();
    event.returnValue = '';
  });
  panel.hidden = false;
  setStage('idle');
})();
`;
