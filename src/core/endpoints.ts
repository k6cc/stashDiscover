/**
 * 端点归一化与「等价写法」候选。
 *
 * 端点写得不标准时（http 被跳 https、带 www 被跳裸域、只填了 host），源站会回 3xx；
 * 浏览器里 3xx 常常因为跨域不带 CORS 头而直接失败，用户看到的就是「连不上」。
 * 这里不改用户的配置，只在网络层失败时按等价写法依次重试，试通就记住。
 */

export function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return String(endpoint ?? "");
  }
}

const BOX_BRANDS: Record<string, string> = {
  "javstash.org": "JAVStash",
  "stashdb.org": "StashDB",
  "theporndb.net": "TPDB",
  "pmvstash.org": "PMVStash",
  "fansdb.cc": "FansDB",
};

/** 源站网页根：取 origin；解析失败退回去掉 /graphql 的写法 */
export function boxWebBase(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return String(endpoint ?? "")
      .replace(/\/graphql\/?$/i, "")
      .replace(/\/+$/, "");
  }
}

/** 场景在源站网页上的地址（原版 boxSceneUrl 同口径） */
export function boxSceneUrl(endpoint: string, sceneId: string): string {
  return boxWebBase(endpoint) + "/scenes/" + sceneId;
}

/** 演员在源站网页上的地址（原版演员详情「品牌名 + 外链」那颗按钮） */
export function boxPerformerUrl(endpoint: string, performerId: string): string {
  return boxWebBase(endpoint) + "/performers/" + performerId;
}

/** 工作室在源站网页上的地址（原版工作室钻取「品牌名 + 外链」那颗按钮） */
export function boxStudioUrl(endpoint: string, studioId: string): string {
  return boxWebBase(endpoint) + "/studios/" + studioId;
}

/**
 * 源站品牌名：javstash.org → JAVStash；未知主机回 fallback（原版 brandNameForEndpoint
 * 第二参同口径，box 的自定义名优先于裸主机），fallback 为空再回裸主机。
 */
export function boxBrandName(endpoint: string, fallback = ""): string {
  const host = hostOf(endpoint)
    .replace(/^www\./i, "")
    .toLowerCase();
  return BOX_BRANDS[host] ?? (fallback.trim() !== "" ? fallback : host);
}

/**
 * 端点比对用的裸键：小写、去协议/路径。
 * Stash 里有的人把端点写成 `javstash`，源配置里是 `https://javstash.org/graphql`，
 * 这两个要认成同一个源。
 */
export function endpointKey(endpoint: string): string {
  const raw = String(endpoint ?? "")
    .trim()
    .toLowerCase();
  if (raw === "") return "";
  const withScheme = raw.includes("://") ? raw : `https://${raw}`;
  try {
    return new URL(withScheme).host.replace(/^www\./i, "");
  } catch {
    return raw.replace(/\/+$/, "").split("/")[0] ?? "";
  }
}

/** 同一个源：裸键相等，或一方是另一方的域名前缀（`javstash` ↔ `javstash.org`） */
export function sameBoxEndpoint(a: string, b: string): boolean {
  const left = endpointKey(a);
  const right = endpointKey(b);
  if (left === "" || right === "") return left === right;
  if (left === right) return true;
  return left.startsWith(`${right}.`) || right.startsWith(`${left}.`);
}

/** 源站实体身份键：`endpoint:stash_id`（小写）。存储键保持原样，比较时按端点别名等价匹配。 */
export function sourceIdKey(endpoint: string, id: string): string {
  return `${String(endpoint ?? "")
    .trim()
    .toLowerCase()}:${String(id ?? "")
    .trim()
    .toLowerCase()}`;
}

export function splitSourceIdKey(key: string): { endpoint: string; id: string } | null {
  const cut = key.lastIndexOf(":");
  if (cut <= 0 || cut >= key.length - 1) return null;
  return { endpoint: key.slice(0, cut), id: key.slice(cut + 1) };
}

/** 键 `endpoint:id` 是否对应当前 endpoint（按别名等价）与 id（小写）。 */
export function sourceIdKeyMatches(key: string, endpoint: string, id: string): boolean {
  const parsed = splitSourceIdKey(key);
  if (parsed === null) return false;
  return (
    parsed.id.trim().toLowerCase() ===
      String(id ?? "")
        .trim()
        .toLowerCase() && sameBoxEndpoint(parsed.endpoint, endpoint)
  );
}

/** 局域网 / 本机源：改写成公网域名或 https 只会更连不上，一律不动 */
export function isLocalHost(hostname: string): boolean {
  const host = String(hostname ?? "").toLowerCase();
  return (
    host === "localhost" ||
    host === "[::1]" ||
    host === "::1" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /\.local$/.test(host) ||
    /^[^.]+$/.test(host) // 单段主机名（docker 服务名等）
  );
}

/**
 * 源站自己就会这么跳的等价写法，顺序即尝试顺序。
 * 返回空数组表示「没有可试的写法」：没写 scheme、本机/内网源、或本来就规范。
 */
export function equivalentEndpoints(endpoint: string): string[] {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return []; // 没写 scheme，无从改写
  }
  if (isLocalHost(url.hostname)) return [];

  const originalPath = url.pathname || "/";
  const path = originalPath === "/" ? "/graphql" : originalPath; // 只填了 host
  const host = url.host;
  const bare = host.replace(/^www\./i, "");
  const isHttp = url.protocol === "http:";
  const out: string[] = [];

  const push = (scheme: string, candidateHost: string): void => {
    const candidate = `${scheme}://${candidateHost}${path}${url.search}`;
    if (candidate !== endpoint && !out.includes(candidate)) out.push(candidate);
  };

  if (path !== originalPath) push(isHttp ? "https" : url.protocol.replace(":", ""), host);
  if (isHttp) push("https", host);
  if (bare !== host) push("https", bare);

  return out;
}
