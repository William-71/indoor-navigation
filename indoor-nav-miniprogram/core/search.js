/**
 * core/search.js — local place search over the venue's own places.
 */

const KIND_NAME = {
  shop: "商店", food: "餐饮", cinema: "电影院", bank: "银行",
  service: "服务", restroom: "洗手间", nursery: "育婴室", transit: "交通"
};

// Colloquial words mapped to place kinds or to words found in place names.
const CONCEPTS = [
  [["厕所", "卫生间", "洗手间", "wc", "toilet", "restroom", "bathroom", "上厕所", "茅厕", "盥洗室", "公厕"], { kind: "restroom" }],
  [["女厕", "女卫生间", "女洗手间", "女士洗手间"], { kind: "restroom", word: "女" }],
  [["男厕", "男卫生间", "男洗手间", "男士洗手间"], { kind: "restroom", word: "男" }],
  [["残厕", "无障碍厕所", "无障碍卫生间", "残疾人厕所", "轮椅厕所"], { kind: "restroom", word: "无障碍" }],
  [["吃饭", "餐厅", "餐馆", "饭店", "美食", "吃的", "餐饮", "食饭", "食嘢", "restaurant", "food", "饿了", "午饭", "晚饭", "早餐", "食店", "搵食", "吃东西"], { kind: "food" }],
  [["电影", "电影院", "戏院", "影院", "看电影", "看戏", "睇戏", "cinema", "movie", "影厅"], { kind: "cinema" }],
  [["银行", "取钱", "提款", "atm", "bank"], { kind: "bank" }],
  [["母婴", "婴儿", "宝宝", "哺乳", "换尿布", "nursery"], { kind: "nursery" }],
  [["客服", "服务中心", "咨询", "问询", "询问处", "information", "customer service"], { words: ["顾客服务中心", "服务台", "接待处"] }],
  [["交通", "坐车", "乘车"], { kind: "transit" }],
  [["咖啡", "coffee", "cafe"], { words: ["咖啡", "cafe", "coffee", "星巴克", "nespresso", "cova"] }],
  [["奶茶", "饮料", "饮品", "喝的", "饮嘢", "喝东西"], { words: ["迷客夏", "tea", "matcha", "鲜芋仙", "星巴克"] }],
  [["甜品", "甜点", "蛋糕"], { words: ["面包", "patisserie", "鲜芋仙", "哈根达斯", "gelato", "chateraise", "la famille", "pastoret", "更纱", "paul lafayet", "godiva", "cova"] }],
  [["寿司", "sushi"], { words: ["寿司", "千两"] }],
  [["日料", "日本菜", "日本料理"], { words: ["寿司", "千两", "拉面", "丼丼屋", "烧肉"] }],
  [["火锅", "打边炉", "hotpot"], { words: ["火锅"] }],
  [["化妆品", "美妆", "护肤", "护肤品", "cosmetics"], { words: ["莎莎", "shiseido", "sk-ii", "kiehl", "clinique", "dior", "nars", "m.a.c", "laneige", "fancl", "ipsa", "植村秀", "l'occitane", "body shop", "laura mercier", "charlotte tilbury", "glycel", "apivita", "yves saint laurent"] }],
  [["珠宝", "首饰", "金饰", "金店", "jewelry", "jewellery"], { words: ["周大福", "周生生", "英皇珠宝", "mabelle"] }],
  [["手表", "钟表", "watch"], { words: ["rolex", "tudor", "seiko"] }],
  [["眼镜", "隐形眼镜", "glasses"], { words: ["眼镜", "jins", "olens", "sweety eyes"] }],
  [["运动", "运动鞋", "球鞋", "sports"], { words: ["nike", "adidas", "new balance", "asics", "马拉松", "skechers", "runderful", "c.p.u."] }],
  [["鞋", "鞋子", "shoes"], { words: ["nike", "adidas", "new balance", "asics", "skechers", "dr. martens", "charles & keith", "oriental traffic"] }],
  [["电器", "电子", "数码", "手机", "electronics"], { words: ["丰泽", "百老汇", "苏宁", "卫讯", "电讯数码", "apple", "hp", "3 shop", "techlife"] }],
  [["衣服", "服装", "买衣服", "买衫", "clothes"], { words: ["g2000", "chevignon", "agnes b", "6ixty 8ight", "o.n.s", "ad-lib", "avenue", "crudo", "intique"] }],
  [["按摩", "按摩椅"], { words: ["osim", "ogawa"] }],
  [["手机壳"], { words: ["casetify"] }],
  [["面包", "bakery"], { words: ["面包", "patisserie", "paul lafayet"] }],
  [["便利店", "士多", "convenience"], { words: ["便利店"] }],
  [["粤菜", "点心", "饮茶"], { words: ["利苑"] }],
  [["面", "拉面", "面条"], { words: ["拉面", "四汤八面"] }],
  [["玩具", "公仔", "盲盒"], { words: ["pop mart", "橡子共和国", "微影", "line friends"] }]
];

const FILLER = /^(我想去|我要去|我想找|我要找|带我去|帮我找|请问|附近的|最近的|附近有|去|到|找|在哪里|在哪|哪里有|哪儿有|哪里可以|有没有|边度有|我想|我要)+|(在哪里|在哪儿|在哪|怎么走|哪里|附近|的地方|吗|呢|呀|店)$/g;

const CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

/** One typo allowed for longer Latin names. */
function fuzzy(a, b) {
  if (a.length < 5 || !/^[a-z0-9]+$/.test(a) || Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

function createSearch(venue, extra) {
  const opts = extra || {};
  const map = {};
  if (opts.t2s) {
    const [t, s] = opts.t2s;
    for (let i = 0; i < t.length; i++) map[t[i]] = s[i];
  }
  map["滙"] = "汇";
  map["塩"] = "盐";
  map["気"] = "气";
  map["菓"] = "果";

  function fold(text) {
    let s = String(text || "").toLowerCase();
    if (s.normalize) s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    let out = "";
    for (const ch of s) out += map[ch] || ch;
    return out.replace(/[’']/g, "'").replace(/\s+/g, " ").trim();
  }
  const compact = (s) => s.replace(/[\s'\-_.·&|@]/g, "");

  const aliases = opts.aliases || {};
  const ordinal = {};
  for (const f of venue.floors) ordinal[f.id] = f.ordinal;
  const reachable = opts.reachable || (() => true);
  const entries = venue.places.filter(reachable).map((p) => {
    const names = [p.label].concat(p.aliases || [], aliases[p.label] || []);
    const folded = names.map(fold);
    return { place: p, names: folded, keys: folded.map(compact) };
  });

  const concepts = CONCEPTS.map(([words, target]) => ({
    words: words.map((w) => compact(fold(w))),
    kind: target.kind,
    word: target.word && fold(target.word),
    match: target.words && target.words.map((w) => compact(fold(w)))
  }));

  function takeFloor(q) {
    let floor = null;
    const rest = q.replace(/(?:^|[^a-z])(?:l|level\s*)([1-6])(?![0-9a-z])|([1-6一二两三四五六])\s*(?:楼|层|f\b)|\b(lg|uc|g|c)\s*(?:层|楼|f\b)|(地下低层|低层地下)|(地下|地面层)|(上层大堂|高层大堂)|(大堂层|大堂)/i,
      (m, a, b, c, lg, g, uc, cc) => {
        if (a) { floor = "L" + a; return /^[^a-z]/.test(m) ? m[0] + " " : " "; }
        if (b) floor = "L" + (CN_NUM[b] || b);
        else if (c) floor = c.toUpperCase();
        else if (lg) floor = "LG";
        else if (g) floor = "G";
        else if (uc) floor = "UC";
        else if (cc) floor = "C";
        return " ";
      });
    return { floor, rest: rest.replace(/^\s*的/, "").trim() };
  }

  function search(query, context) {
    const ctx = context || {};
    const limit = ctx.limit || 8;
    let q = fold(query);
    if (!q) return [];
    const parsed = takeFloor(q);
    if (parsed.floor && !parsed.rest) {
      return entries.filter((e) => e.place.floorId === parsed.floor && e.place.kind !== "restroom")
        .sort((a, b) => (b.place.radiusM || 0) - (a.place.radiusM || 0)).slice(0, limit).map((e) => item(e.place));
    }
    q = parsed.rest || q;
    const floor = parsed.floor;
    const stripped = q.replace(FILLER, "").trim() || q;
    const key = compact(stripped);
    if (!key) return [];

    const hits = concepts.filter((c) => c.words.some((w) => w === key || (w.length >= 2 && key.indexOf(w) >= 0)));
    // Prefer the most specific restroom wording.
    const specific = hits.filter((c) => c.word);
    const active = specific.length ? specific : hits;

    const scored = [];
    for (const e of entries) {
      const p = e.place;
      if (floor && p.floorId !== floor) continue;
      let score = 0;
      for (let i = 0; i < e.keys.length; i++) {
        const k = e.keys[i];
        const bias = i === 0 ? 5 : 0;
        if (k === key) score = Math.max(score, 100 + bias);
        else if (k.indexOf(key) === 0) score = Math.max(score, 80 + bias);
        else if (k.indexOf(key) > 0) score = Math.max(score, 65 + bias);
        else if (k.length >= 2 && key.indexOf(k) >= 0) score = Math.max(score, 55 + bias);
        else if (!score && fuzzy(key, k)) score = 40 + bias;
      }
      for (const c of active) {
        if (c.kind && p.kind === c.kind && (!c.word || e.names[0].indexOf(c.word) >= 0)) score = Math.max(score, 50);
        if (c.match && c.match.some((m) => e.keys.some((k) => k.indexOf(m) >= 0))) score = Math.max(score, 45);
      }
      if (!score) continue;
      if (ctx.floorId && ordinal[ctx.floorId] != null) score -= Math.min(8, Math.abs(ordinal[p.floorId] - ordinal[ctx.floorId]) * 2);
      if (p.label === "餐饮" || p.label === "小食") score -= 10;
      if (ctx.accessible && p.label === "无障碍洗手间") score += 6;
      let dist = 0;
      if (ctx.x != null) dist = Math.hypot(p.x - ctx.x, p.y - ctx.y);
      // On a tie, a higher floor is listed before a lower one.
      const below = ctx.floorId && ordinal[p.floorId] < ordinal[ctx.floorId] ? 1 : 0;
      scored.push({ e, score, dist, below });
    }
    scored.sort((a, b) => b.score - a.score || a.dist - b.dist || a.below - b.below || a.e.place.id - b.e.place.id);

    // Collapse repeated facilities on the same floor.
    const seen = new Set();
    const out = [];
    for (const s of scored) {
      const p = s.e.place;
      const group = p.kind === "cinema" && !/[0-9]/.test(key) ? "cinema" : p.label;
      const id = p.floorId + "|" + group;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(item(p));
      if (out.length >= limit) break;
    }
    return out;
  }

  function item(p) {
    const alias = p.aliases && p.aliases[0] && p.aliases[0].length <= 24 ? " · " + p.aliases[0] : "";
    return { id: p.id, label: p.label, sublabel: p.floorId + " · " + (KIND_NAME[p.kind] || "") + alias, floorId: p.floorId, nodeId: p.nodeId };
  }

  return { search, fold, kindName: (k) => KIND_NAME[k] || "" };
}

module.exports = { createSearch };
