/**
 * 场景详情弹窗里的演员名字浮动卡（原版 `showPerformerCard` 复刻）：
 * 固定定位的 2:3 头像框 + 左下年龄 / 右下国旗；点击卡片在新标签打开源站演员页。
 * 点击外部 / 弹窗 body 滚动 / 关闭弹窗时收起。
 */
import { tc } from "../../core/i18n";

export interface PerformerCardInfo {
  age: string;
  country: string;
  image: string;
}

export interface PerformerCardOptions {
  /** 本地演员头像（有则可立即显示） */
  image: string;
  /** 源站演员页 URL */
  url: string;
  /** 异步补年龄 / 国籍 / 源站头像 */
  loadInfo: () => Promise<PerformerCardInfo>;
}

let cardEl: HTMLElement | null = null;
let cardPill: HTMLElement | null = null;
let cardScrollHost: HTMLElement | null = null;

export function hidePerformerCard(): void {
  if (cardEl !== null) {
    cardEl.remove();
    cardEl = null;
  }
  cardPill = null;
  document.removeEventListener("click", hidePerformerCard);
  if (cardScrollHost !== null) {
    cardScrollHost.removeEventListener("scroll", hidePerformerCard);
    cardScrollHost = null;
  }
}

export function showPerformerCard(pill: HTMLElement, options: PerformerCardOptions): void {
  if (!pill.isConnected) return;
  if (cardEl !== null && cardPill === pill) {
    hidePerformerCard();
    return;
  }
  hidePerformerCard();

  const card = document.createElement("div");
  card.className = "ssd-performer-card";
  card.title = tc("在新标签页打开演员页", "Open performer page in a new tab");
  card.addEventListener("click", (event) => {
    event.stopPropagation();
    window.open(options.url, "_blank", "noopener,noreferrer");
    hidePerformerCard();
  });

  const wrap = document.createElement("div");
  wrap.className = "ssd-perf-avatar-wrap";
  let avatarImg: HTMLImageElement | null = null;
  const mountAvatar = (src: string): void => {
    if (src === "" || avatarImg !== null) return;
    const img = document.createElement("img");
    img.className = "ssd-perf-avatar";
    img.alt = "";
    wrap.classList.add("is-loading");
    img.onload = img.onerror = () => wrap.classList.remove("is-loading");
    img.src = src;
    wrap.insertBefore(img, wrap.firstChild);
    avatarImg = img;
  };
  if (options.image !== "") mountAvatar(options.image);
  else wrap.classList.add("is-loading");

  const ageEl = document.createElement("span");
  ageEl.className = "ssd-perf-badge ssd-perf-age";
  ageEl.style.display = "none";
  wrap.appendChild(ageEl);
  const flagEl = document.createElement("span");
  flagEl.className = "ssd-perf-badge ssd-perf-flag";
  flagEl.style.display = "none";
  wrap.appendChild(flagEl);
  card.appendChild(wrap);
  document.body.appendChild(card);

  const rect = pill.getBoundingClientRect();
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const left = Math.max(
    8,
    Math.min(rect.left + rect.width / 2 - cw / 2, window.innerWidth - cw - 8),
  );
  let top = rect.top - ch - 8;
  if (top < 8) top = rect.bottom + 8;
  if (top + ch > window.innerHeight - 8) top = Math.max(8, window.innerHeight - ch - 8);
  card.style.left = left + "px";
  card.style.top = top + "px";

  cardEl = card;
  cardPill = pill;
  document.addEventListener("click", hidePerformerCard);
  const host = document.querySelector<HTMLElement>(".ssd-modal .ssd-modal-body");
  if (host !== null) {
    host.addEventListener("scroll", hidePerformerCard);
    cardScrollHost = host;
  }

  options
    .loadInfo()
    .then((info) => {
      if (cardEl !== card) return;
      if (avatarImg === null && info.image !== "") mountAvatar(info.image);
      else if (avatarImg === null) wrap.classList.remove("is-loading");
      if (info.age !== "") {
        ageEl.textContent = info.age;
        ageEl.style.display = "";
      }
      const country = info.country
        .toUpperCase()
        .replace(/[^A-Z]/g, "")
        .slice(0, 2);
      if (country !== "") {
        flagEl.style.display = "";
        const flagImg = document.createElement("img");
        flagImg.src = "https://flagcdn.com/w40/" + country.toLowerCase() + ".png";
        flagImg.alt = country;
        flagImg.onerror = () => {
          flagEl.textContent = country;
          flagImg.remove();
        };
        flagEl.appendChild(flagImg);
      }
    })
    .catch(() => {
      if (cardEl === card && avatarImg === null) wrap.classList.remove("is-loading");
    });
}
