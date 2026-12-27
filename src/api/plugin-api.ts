/**
 * Stash 插件运行时的最小类型面。
 *
 * 这里只声明本仓库真正用到的成员，全部是结构化类型；拿不到 `PluginApi` 时
 * 一律返回 null，由调用方决定降级（绝不因为插件 API 变了就整站抛异常）。
 */

export interface ReactLike {
  createElement(
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown;
  Children: { toArray(children: unknown): unknown[] };
  Fragment: unknown;
  useState<T>(initial: T): [T, (next: T | ((prev: T) => T)) => void];
  useEffect(effect: () => unknown, deps?: unknown[]): void;
  useRef<T>(initial: T): { current: T };
}

export interface PluginApi {
  React?: ReactLike;
  GQL?: { useConfigurationQuery?: () => { data?: unknown } };
  register?: { route?: (path: string, component: unknown) => void };
  patch?: {
    before?: (name: string, fn: (props: Record<string, unknown> | null) => unknown[]) => void;
    after?: (
      name: string,
      fn: (props: Record<string, unknown> | null, ctx: unknown, original: unknown) => unknown,
    ) => void;
  };
  libraries?: {
    Bootstrap?: { Nav?: Record<string, unknown>; Button?: unknown; Modal?: unknown };
    ReactFontAwesome?: { FontAwesomeIcon?: unknown };
    FontAwesomeSolid?: { faFlask?: unknown };
    ReactRouterDOM?: { NavLink?: unknown };
    Intl?: { useIntl?: () => { locale?: string } };
  };
}

export function getPluginApi(): PluginApi | null {
  const api = (window as unknown as { PluginApi?: PluginApi }).PluginApi;
  return api ?? null;
}
