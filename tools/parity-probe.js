/**
 * 差分对拍用的页面探针（P12）。
 *
 * 一份脚本同时跑在新旧实现上，所以要兼容两套 DOM：
 * 卡片都外套 Stash 原生 `.scene-card`，分组是新 `.ssd-follow-group` / 旧 `.ssd-dp-fgrp`。
 * 返回的字段只用于"条数 / 顺序 / 名次 / 分组 / 计数"这类不允许差异的比较，
 * 文案措辞不参与。
 */
async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const text = (node) =>
    node
      ? String(node.innerText || node.textContent || "")
          .replace(/\s+/g, " ")
          .trim()
      : null;
  const uniq = (nodes) => [...new Set(nodes)];
  const tabs = () => [...document.querySelectorAll(".ssd-dp-tab")];
  const cards = () =>
    uniq([...document.querySelectorAll(".ssd-dp-page .scene-card, .ssd-dp-page .ssd-scene-card")]);
  const cardKey = (card) => {
    const title = text(
      card.querySelector(".card-section-title .TruncatedText") ||
        card.querySelector(".card-section-title"),
    );
    return title || (card.dataset && card.dataset.key) || "?";
  };
  /** 视图在旧实现里改名过：热门 = 网站上新 */
  const VIEW_ALIASES = {
    总览: ["总览"],
    关注: ["关注"],
    最新: ["最新"],
    热门: ["热门", "网站上新"],
    发现演员: ["发现演员", "演员"],
    工作室: ["工作室"],
  };
  const findTab = (label) => {
    const names = VIEW_ALIASES[label] ?? [label];
    return tabs().find((node) => names.some((name) => (text(node) ?? "").startsWith(name)));
  };
  const keys = () => cards().slice(0, 30).map(cardKey);
  const nextButton = () =>
    [
      ...document.querySelectorAll(
        ".ssd-pagebtn, .ssd-pager .pagination .btn, .pagination .btn, .ssd-dp-pager button, .ssd-dp-pager a, .ssd-dp-pager .btn",
      ),
    ].find((button) => {
      const label = text(button) || "";
      const aria = button.getAttribute("aria-label") || button.title || "";
      return label === "›" || label === ">" || aria.includes("下一页") || /next/i.test(aria);
    });
  const groups = () => {
    const nodes = uniq([
      ...document.querySelectorAll(".ssd-follow-group"),
      ...document.querySelectorAll(".ssd-dp-fgrp"),
    ]);
    return nodes.map((node) => {
      const raw =
        text(node.querySelector(".ssd-follow-head, .ssd-dp-fgrp-head")) || text(node) || "";
      const name = text(
        node.querySelector(".ssd-follow-name, .ssd-dp-fgrp-name, .ssd-dp-grpchip-name"),
      );
      return {
        name: name || raw.replace(/\s+(?:\d+.*|回看期内.*)$/, "").trim(),
        numbers: raw.match(/\d+/g) ?? [],
        raw,
      };
    });
  };
  const waitCards = async () => {
    let last = -1;
    let stable = 0;
    for (let i = 0; i < 40; i += 1) {
      await sleep(250);
      const count = cards().length;
      if (count > 0 && count === last) stable += 1;
      else stable = 0;
      last = count;
      if (stable >= 4) return;
    }
  };
  const storage = () => {
    const out = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("SSD:")) continue;
      const value = localStorage.getItem(key) ?? "";
      out[key] = value.length > 4000 ? value.slice(0, 4000) + "…" : value;
    }
    return out;
  };
  /** 两边都切到同一个源，数据才有可比性；TPDB 是本机镜像里有数据的那一个 */
  const pickSource = async () => {
    const selects = [...document.querySelectorAll("select")];
    const select = selects.find((node) =>
      [...node.options].some((option) => /theporndb|TPDB/i.test(option.textContent ?? "")),
    );
    if (!select) return null;
    const option = [...select.options].find((node) =>
      /theporndb|TPDB/i.test(node.textContent ?? ""),
    );
    if (option && select.value !== option.value) {
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await sleep(6000);
    }
    return option ? option.textContent.trim() : null;
  };
  await pickSource();
  await waitCards();

  const snapshot = {
    chips: text(document.querySelector(".ssd-dp-chips")),
    tabs: tabs().map((tab) => text(tab)),
    views: {},
    ignored: null,
    storage: storage(),
  };

  for (const label of ["总览", "关注", "最新", "热门", "发现演员", "工作室"]) {
    const tab = findTab(label);
    if (!tab) {
      snapshot.views[label] = { missing: true };
      continue;
    }
    tab.click();
    await waitCards();
    const view = {
      chips: text(document.querySelector(".ssd-dp-chips")),
      cardCount: cards().length,
      keys: keys(),
      ranks: [...document.querySelectorAll(".ssd-overlay-rank")].map((node) => text(node)),
      groups: groups(),
      ignoredText: text(
        document.querySelector(".ssd-follow-ignored, .ssd-dp-ignbar-text, .ssd-dp-ignbar"),
      ),
    };
    if (label === "最新") {
      for (let page = 2; page <= 3; page += 1) {
        const next = nextButton();
        if (!next || next.disabled) break;
        next.click();
        await sleep(1600);
        view["page" + page] = keys();
      }
    }
    snapshot.views[label] = view;
  }

  return snapshot;
};
