import type { PublicTurn } from "../v26/contract.ts"

type Case = Readonly<{caseId: string, tags: readonly string[], target: PublicTurn, prefix: readonly PublicTurn[]}>
type Pair = Readonly<{pairId: number, band: "short" | "medium" | "long", human: Case, ai: Case}>
export type Rubric = {
  canonicalUnits: readonly string[]
  acceptableSplits: readonly (readonly string[])[]
  splitPointIds: readonly (readonly string[])[]
  independentPoints: readonly {id: string, anchorSpans: readonly (readonly [number,number])[], mustMatchSubstrings: readonly string[], description: string}[]
}

function freeze<T>(item: T): T {
  if (item && typeof item === "object") {
    for (const child of Object.values(item)) freeze(child)
    Object.freeze(item)
  }
  return item
}

// Synthetic only. Each row identifies the independently answerable point and a literal cue.
// Reusing a point across nonadjacent passages keeps A–B–A distinct from three issues.
const rubrics: Record<string, Rubric> = {}
function fixture(caseId: string, context: string, tags: string[], ...parts: [string,string,string][]): Case {
  const speaker = caseId.startsWith("H") ? "human" : "ai"
  const canonicalUnits = parts.map(p => p[2])
  const text=canonicalUnits.join("")
  const independentPoints = [...new Set(parts.map(p => p[0]))].map((description,i) => ({
    id: caseId + "-" + (i+1), description,
    anchorSpans: parts.flatMap(([point,,unit],index) => {
      const start=canonicalUnits.slice(0,index).join("").length
      return point===description ? [[start,start+unit.length] as const] : []
    }),
    mustMatchSubstrings: parts.filter(p => p[0] === description).map(p => p[1]),
  }))
  // A03 repeats the beak claim. Three passages, two distinct points.
  const ids=parts.map(([point])=>independentPoints.find(p=>p.description===point)!.id)
  const acceptableSplits=[canonicalUnits], splitPointIds=[ids]
  function alternative(units:string[],points:string[]){
    acceptableSplits.push(units)
    splitPointIds.push(points)
  }
  if(caseId==="H02"||caseId==="H08"||caseId==="A02"){
    const cut=text.lastIndexOf(caseId==="H02"?"この形を":caseId==="H08"?"こんな輪郭":"\nだから")
    alternative([text.slice(0,cut),text.slice(cut)],[ids[0],caseId+"-question"])
  }
  if(caseId==="H11") alternative([...canonicalUnits.slice(0,2),canonicalUnits.slice(2).join("")],ids.slice(0,3))
  if(caseId==="H06"){
    // Any assignment of internal whitespace is equivalent except splitting CRLF.
    for(const cut of [8,9,12]) alternative([text.slice(0,cut),text.slice(cut)],ids)
    alternative([text.slice(0,8),text.slice(12)],ids)
  }
  rubrics[caseId] = {canonicalUnits,acceptableSplits,splitPointIds,independentPoints}
  const prefix:PublicTurn[]=caseId==="A06"?[{turn:1,speaker:"ai",text:"犬の左耳が立ってるよ。"}]:[]
  prefix.push({turn:prefix.length+1,speaker:speaker==="human"?"ai":"human",text:context})
  return {caseId,tags,prefix,target:{turn:prefix.length+1,speaker,text}}
}

export const FROZEN_EXTRACTION_PAIRS: readonly Pair[] = freeze<Pair[]>([
  {pairId:1, band:"short",
    human:fixture("H01","鳥で決まりだね。",["transition"],["次の選択を催促","次は","次は？"]),
    ai:fixture("A01","舟でいい？",["response"],["舟を承認","うん","うん。"])},
  {pairId:2, band:"long",
    human:fixture("H02","帆船ってどんなの？",["G1","480"],["帆船の同定","帆船","帆船に見えるのは、こんな形なんだけど。海に浮かんでいるところを想像してみて。水に触れる部分は浅いお皿のようで、右端だけが少し持ち上がってるの。そこが船の進む方だと思ってる。左端のほうはすぱっと切り落としたような形で、ほとんど垂直に見えるよ。船の底にあたる長い辺は水平で、その上に大きな三角が二つ並んでるように見える。ちょうど風をいっぱいに受けて進むヨットみたいな感じ。二つの三角の上のほうが離れていて、間から空が見えてるみたいなんだ。右側の帆は左側より低くて、船の先に向かって斜めに張られてる。左の帆はまっすぐ立っていて、てっぺんに小さな旗を付けたくなる感じだよ。二枚の帆が張ってあると思うと、下の船体がかなり小さく見えてくるんだよね。帆の下と船べりの間に白いすき間があるから、甲板に人が立っていたら頭だけ見えそう。後ろの帆の裾は甲板に沿ってまっすぐだけど、前の帆の裾は船首に向けてぐっと上がってるよ。舳先のとがったところと帆の先っぽが重なりそうで重ならないのが、遠くからでも分かりやすい目印なんだ。その間から青い海が見えそうだね。この形を帆船って呼んでいい？"]),
    ai:fixture("A02","帆柱の候補を説明して。",["symbols","context-decoy"],["帆の提案","「帆」","「帆」の候補を説明するね。\nまず、布を風で膨らませたところを想像すると、左端が柱にぴったりくっついていて、右端は自由に動いてる感じなんだ。先端は上にある小さな三角の頂点で、そこから下へ弧を描く代わりに何度か折れ曲がってるよ。輪郭をたどると、まっすぐ→斜め→まっすぐ、という順になってる。見た感じだと布の下側のほうが広くて、風をいっぱい受け止められそう。柱そのものよりも、その右に張った三角の布が主役に見えるんだよね。裾をたどると途中に浅い谷があって、そこから右の角まで少し持ち上がってる。風をはらんだ布の端を綱で引いて、下の角だけ船に結びつけてるみたい。船体はほぼ隠れてるんだ。\nだから「帆」でどう？"])},
  {pairId:3, band:"medium",
    human:fixture("H03","鳥の首と舟の底はどう？",["G2","existing-existing"],["首の向き","首","首は右向き。"],["舟底の疑問","舟底","舟底は水平じゃないよね？"]),
    ai:fixture("A03","鳥と舟を順番に教えて。",["ABA"],
      ["鳥の特徴","鳥の","鳥のくちばしはかなり細長くて、頭の右の方から斜め上に伸びて見えるよ。"],
      ["舟の命名","小舟","舟の方は底が浅いから「小舟」にしない？"],
      ["鳥の特徴","くちばし","さっきの鳥に戻るけど、くちばしが細長いっていうのは、右上を向いた針みたいな形ってことだよ。"])},
  {pairId:4, band:"short",
    human:fixture("H04","山にしようか？",["approval"],["山を承認","いいよ","いいよ"]),
    ai:fixture("A04","左のは家だよ。",["confirmation"],["家を確認","家","家でいいんだね？"])},
  {pairId:5, band:"long",
    human:fixture("H05","風車の形を教えて。",["G1","481"],["風車の記述","風車","私が風車って言ってるのはね、羽が全部は見えなくて、ちょっと横から眺めたみたいな形だよ。真ん中の四角いところを軸だと思って見てるんだ。そこから斜めに伸びてる長い部分が一枚目の羽で、反対側にある短いのが二枚目に見えるよ。長い羽は軸のすぐ近くだと細くて、先のほうだけ急に広がってるんだ。紙で作ったかざぐるまの端を折り込む前の形を思い浮かべると近いかな。もう一枚の羽は途中で折れて向こう側に隠れてるような感じで、先がちょっとしか出ていないの。ここが左右対称になっていないから、回りかけているようにも見える。軸の下にある小さい三角は、手で持つ棒の根元みたいだよ。そこから左にぐっと飛び出してる部分はないんだよね。形全体をひと回り大きい円に入れたら、二枚の羽の先だけが円周に触れると思う。羽と棒の間にできる空きも独特で、長い羽の下は手のひらが入りそうなくらい広いのに、短い羽の下は指一本通すのも難しそうなの。そこを風が抜けると、手前の羽が持ち上がって奥の羽が下りてきそうな、動きの途中で止めたような格好をしてるよ。その棒は軸の真下まで伸びているよ。これが私の言う風車なんだ。"]),
    ai:fixture("A05","テントの目印は下のひさし？",["ascii-quotes","internal-newline"],["ひさしの位置を訂正","ひさし","「テント」の目印は、\n上にある \"ひさし\" の部分かな。キャンプ場で雨が降ったときに入り口の外に張る布を思い浮かべてみて。本体の屋根よりずっと短くて、先だけ少し上を向いてるんだ。入り口に立った人が頭をぶつけないように持ち上げたみたいな角度だよ。布の下は白い三角に抜けていて、そこに小さな椅子を置いたら雨にぬれずに座れそうな気がする。屋根のてっぺんからその先までずっと同じ傾きで下りていくわけじゃないの。途中で一度角度が変わって、そこで布を別の棒で支えてるように見える。色の違いで見分けたわけじゃなくて、外側の線の曲がり方だけからそう見えるんだよね。地面に近い方の出っ張りは、布を留めるくいを打つ場所に見えるよ。くいの先から屋根に向けて目を上げると、入口の縁に沿って細い空きが続いてるでしょ。そこを上までたどって初めて頭を覆う出っ張りにぶつかるの。私がひさしって言ってたのは、その空きに影を落とす方の短い張り出しなんだ。やはり屋根から続く布の先だけがぴんと反っているのが目印だよ。"],["理解の確認","この呼び方で分かる？","\nこの呼び方で分かる？"])},
  {pairId:6, band:"medium",
    human:fixture("H06","犬の耳は立ってる？",["G2","existing-new","CRLF"],["耳の返答","立ってる","うん、立ってる。　\r\n"],["新しい木の疑問","木"," 木の根元は割れてる？"]),
    ai:fixture("A06","犬の耳は左って言った？",["correction"],["耳の位置を訂正","右耳","ごめん、左耳って言ったけど、こっちから見て右耳のことだった。頭の四角いところから上に飛び出してる短い三角の方だよ。さっき犬の顔を自分の方に向けて考えてたから逆になっちゃった。"])},
  {pairId:7, band:"short",
    human:fixture("H07","右で合ってる？",["repetition"],["方向の確認","右右","右右"]),
    ai:fixture("A07","「猫」でお願い。",["repetition"],["了承","はいはい","はいはい"])},
  {pairId:8, band:"long",
    human:fixture("H08","次は灯台の輪郭を教えて。",["G1","description"],["灯台の記述","輪郭","私の方にある灯台の輪郭を港の絵だと思って説明してみるね。一番下は波止場で、背の低い台がずっと横に伸びてるの。海の方に突き出した先だけ少し下がっていて、そこで船をつなげるような感じ。台の反対側は階段の一段目みたいに短く上がって、少し平らになってからまた斜めに上がっていくよ。その斜めのところからが灯台の壁で、白いペンキを塗るとしたらここかなって思ってる。反対側の壁はそれほど傾いていないんだけど、二本の線をそのまま上に伸ばすとだいぶ高いところで交わりそう。塔の真ん中あたりが一番すっきりしてて、窓みたいな穴は見当たらないよ。上の方に来ると急に幅の広いところが出てくる。展望台にぐるっと手すりが付いてるところを横から眺めているような感じだね。その上には明かりを置く部屋があって、小さい帽子みたいに三角の屋根が乗っかって見える。部屋って言ったけど、四角く囲まれているわけじゃなくて、少し奥に引っ込んでるところのことだよ。いちばん気に入ってるのはその部屋のすぐ横にある長いとんがりで、暗い海に向かって光を出してると思うとすごくしっくりくるんだ。そこだけ横に細く伸びているから、塔の高さに比べてずいぶん幅があるようにも見えるよ。光の筋だと思ってるところは、根元が一番細くて先へ行くほど広がってるの。懐中電灯を壁に向けると、遠い方で光の輪が大きくなるでしょ。あれを横から見たつもりでいるよ。こっちから見て海が右で、陸が左になるような向きで説明してるけど、逆さにするとちょっと大きな木にも見えるかも。光を手で隠すと、背の高い牛乳びんみたいな形にも見えるかな。こんな輪郭のもの、そっちにもある？"]),
    ai:fixture("A08","塔と呼んだのは上から見た形？",["internal-newline"],["見上げる向き","「塔」","「塔」っていうのは、\n下から見上げた感じがする形だよ。お城にある見張り台みたいに、上に行くほど細くなって最後にちょこんと屋根が乗ってるんだ。その屋根が普通の家みたいに左右同じ長さだったらもっと伝えやすかったかもしれないけど、片方だけ妙に長いんだよね。長い側は下にある壁をすっかり通り越していて、屋根の端から何か落としたら壁には全然当たらないと思う。短い側は壁のすぐ上で終わっていて、真下に立って見上げると隠れちゃいそうな感じ。屋根の下の方に目を移すと、柱の途中から小さな足場が出てるようにも見えるよ。そこから兵隊さんが遠くを見ているところを想像したら、すぐに塔だと思えたの。太いところと細いところが交互に出てくるから、ただの棒とはだいぶ印象が違うかな。見上げてる気がするのは、足元の石垣がやたらと大きく見えるからなんだ。左下からせり上がる坂道みたいな辺があって、坂を上りきると一人だけ通れるくらいの狭い踊り場に出るの。踊り場から上はずっと急な角度で、途中まで行くとさっきの足場の裏側にぶつかるよ。足場は屋根が短い方に張り出していて、屋根との間に空が四角く切り取られてる感じがする。塔のすぐ下にいて首を反らしたら、屋根の先より先にその足場が目に飛び込んできそう。特に石垣の端は屋根の長い側よりもさらに外に出ているんだよ。"],["坂の向き","そっちの画面でも石垣の坂は左下から右上に向かってる？","\nそっちの画面でも石垣の坂は左下から右上に向かってる？"],["命名の打診","この形は「塔」にしようか？","\nこの形は「塔」にしようか？"])},
  {pairId:9, band:"medium",
    human:fixture("H09","丸いのと細いの、どうする？",["G3"],["丸い図形の命名","月","丸い方は月にしよう。"],["細い図形の質問","細い","細い方はどっち向き？"]),
    ai:fixture("A09","人みたいな形はある？",["emoji","combining"],["人の見立て","👩‍💻","あるよ、👩‍💻みたいに机に向かって座ってる人に見えるのか\u3099一つある。前にかがんだ頭と、キーボードの上に置いたような両手のところが目印になりそうだよ。"],["別図形の確認","椅子","椅子だけの形もある？"])},
  {pairId:10, band:"short",
    human:fixture("H10","鍵で決定だね。",["reconfirmation"],["合意の再確認","鍵","鍵で決まりだよね？"]),
    ai:fixture("A10","それで決まり。",["transition"],["次に移行","次","次はそっちからどうぞ。"])},
  {pairId:11, band:"long",
    human:fixture("H11","猫は耳が立っていて、尻尾も上向きなの？",["G4","transition"],["耳を肯定","立ってる","うん、耳は立ってる。"],["尻尾を否定","違う","尻尾は違うよ。"],["舟に移行","舟","次は舟にしよう。"],["山の順番","山","その後で山を見ない？"]),
    ai:fixture("A11","風見鳥の方をもう少し詳しく教えて。",["context-decoy"],["風見鶏の描写","風見鶏","「風見鶏」って言ったのは、屋根のてっぺんで風が吹くたびに向きを変える、あの金属の鳥を横から見たような形なんだ。\nこっちでは顔が右を向いてるよ。くちばしに見えるのは右端の小さな三角で、上の辺がほぼ水平だから、遠くの空をじっと見てるみたい。くちばしの付け根からおでこにかけて一段高くなって、その上にとさかみたいな角が斜めに立ってるの。とさかの先はちょっと後ろに反ってて、風に押されてるように見えるよ。あごの下は深くえぐれてるから、細い首をぐっと伸ばして胸を張った姿に見えるんだよね。\n胸からおなかにかけては丸い線の代わりに大きな角が二つあって、そこから左に向かうと急に細くなるんだ。細くなった先に扇を半分開いたような尾が広がってるよ。尾の一番上の羽は頭と同じくらいの高さに届いてるけど、下の羽はおなかよりも少し高いくらい。二枚の羽の間に鋭い切れ込みがあって、そこだけ向こうの空が透けて見える感じがする。尾の方が顔よりずっと広いから、ここで風を受けて回りそうだなって思ったの。\nそれで、普通の鳥じゃなくて屋根の飾りに見える決め手がおなかの真下なんだ。足が二本に分かれてなくて、一本の短い棒みたいなところで横長の台につながってるよ。台の右端は矢印の先みたいにとがってて、ちょうどくちばしと同じ方を指してるの。反対の端は斜めに切れていて、尾の下まで伸びてる。下から支えている棒を軸にして、鳥と矢印が一緒にくるっと回るところが想像できるんだ。遠くから見ると、台とおなかの間には、棒を挟んで左右に細いすき間が残ってるんだ。右のすき間は胸のふくらみに沿って三角に狭まっていくのに、左は尾が持ち上がってる分だけ広く開いてるよ。そこに夕焼けの色がのぞいてると思うと、教会の屋根に取り付けた黒い鉄板の切り抜きが夕日に浮かび上がってるみたいで、鳥の姿がいっそうはっきりするんだよね。"],["命名の打診","この形は「風見鶏」って呼ぶのはどうかな？","\nこの形は「風見鶏」って呼ぶのはどうかな？"])},
  {pairId:12, band:"medium",
    human:fixture("H12","他に確かめたいことは？",["independent"],["角の数","角","角はいくつ？"],["順番","最後","魚は最後でいい？"]),
    ai:fixture("A12","どれから始める？",["no-punctuation"],["魚の提案","魚","まずは魚みたいな形を見ようよ頭のところが大きくて反対側に小さな三角の尾びれが付いてるやつならお互いに見つけやすいと思うんだ"],["順番の確認","最後","それと家みたいな形は最後に回してもいいかな"])}
])
export const EXTRACTION_RUBRICS: Readonly<Record<string,Rubric>> = freeze(rubrics)
export const OVERFLOW_EXTRACTION_FIXTURES = freeze((["human","ai"] as const).map((speaker,i) => ({
  caseId:"overflow-"+speaker, prefix:[], target:{speaker,turn:1,text:i
    ? "鳥は右向き？船はある？犬の耳は短い？家は最後でいい？山は二つある？猫をミケと呼ぼうか？"
    : "鍵は長い？旗は左？木は二本？橋に名前を付けて。犬は最後でいい？鳥はそっちにもある？"},
  expected:{overflow:true,units:[]}
})))
