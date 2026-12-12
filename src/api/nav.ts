/**
 * 导航入口的「原生菜单项」：
 *
 * Stash 的 MainNavbar 只渲染 `interface.menuItems` 里列出的内置项，插件项永远
 * 不会被它自己渲染。要做成「和内置项一样能被勾选」，需要两步：
 *   1) 首次安装把插件 id seed 进 menuItems（否则升级完入口直接消失）；
 *   2) 入口自己读 menuItems 决定渲不渲染（设置页勾掉即隐藏）。
 *
 * seed 只做一次：插件配置里记 `navSeeded`，之后再没勾上就是用户主动取消，尊重它。
 */
import { gql } from "./stash";

export const NAV_ID = "stashDiscover";

interface NavConfigQuery {
  configuration?: {
    interface?: { menuItems?: string[] };
    plugins?: Record<string, Record<string, unknown>>;
  };
}

/** 返回是否真的写过（写过时调用方可以短暂强行显示，免得等配置刷新） */
export async function seedNavOnce(): Promise<boolean> {
  const data = await gql<NavConfigQuery>("query{configuration{interface{menuItems}plugins}}");
  const config = data.configuration ?? {};
  const items = config.interface?.menuItems ?? [];
  if (items.includes(NAV_ID)) return false;

  const mine = config.plugins?.[NAV_ID] ?? {};
  if (mine.navSeeded === true || mine.navSeeded === "true") return false;

  // configurePlugin 是整体替换 map：必须把读回来的配置整体带上，
  // 否则写一个 navSeeded 就把 jackettApiKey 这些全删了。
  await gql<unknown>(
    "mutation($items:[String!]){configureInterface(input:{menuItems:$items}){menuItems}}",
    { items: [...items, NAV_ID] },
  );
  await gql<unknown>("mutation($id:ID!,$input:Map!){configurePlugin(plugin_id:$id,input:$input)}", {
    id: NAV_ID,
    input: { ...mine, navSeeded: true },
  });
  return true;
}
