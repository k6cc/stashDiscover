/**
 * Stash GraphQL 客户端（同源、带会话 cookie）。
 *
 * 只用 fetch，不引入任何单例：拿不到 HTTP 层错误也统一包成 AppError，
 * UI 侧按 kind 取文案。
 */
import { AppError, classifyError } from "../core/errors";
import { appUrl } from "../core/url";

interface GraphQLErrorLike {
  message?: string;
}

interface GraphQLBody<T> {
  data?: T;
  errors?: GraphQLErrorLike[];
}

export async function gql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  const payload = variables ? { query, variables } : { query };

  let response: Response;
  try {
    response = await fetch(appUrl("/graphql"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (cause) {
    throw new AppError(classifyError(cause), "graphql: request failed", { cause });
  }

  if (!response.ok) {
    throw new AppError(
      classifyError({ status: response.status }),
      `graphql: HTTP ${response.status}`,
    );
  }

  const body = (await response.json()) as GraphQLBody<T>;
  if (body.errors && body.errors.length > 0) {
    const message = body.errors.map((item) => item.message ?? "unknown").join("; ");
    throw new AppError("source", `graphql: ${message}`);
  }
  if (body.data === undefined) throw new AppError("source", "graphql: empty data");

  return body.data;
}

/** 库内收藏演员（含 stash-box 关联）：关注页「从收藏导入」用 */
export interface StashFavoritePerformer {
  id: string;
  name: string;
  image: string | null;
  stashIds: { endpoint: string; stashId: string }[];
}

interface FavoritePerformersQuery {
  findPerformers?: {
    performers?: {
      id?: string;
      name?: string;
      image_path?: string | null;
      stash_ids?: { endpoint?: string; stash_id?: string }[] | null;
    }[];
  };
}

export async function favoritePerformers(): Promise<StashFavoritePerformer[]> {
  const data = await gql<FavoritePerformersQuery>(
    "query{findPerformers(performer_filter:{filter_favorites:true},filter:{per_page:-1})" +
      "{performers{id name image_path stash_ids{endpoint stash_id}}}}",
  );
  const rows = data.findPerformers?.performers ?? [];
  return rows
    .filter(
      (row): row is typeof row & { id: string } => typeof row.id === "string" && row.id !== "",
    )
    .map((row) => ({
      id: row.id,
      name: typeof row.name === "string" ? row.name : "",
      image: typeof row.image_path === "string" && row.image_path !== "" ? row.image_path : null,
      stashIds: (row.stash_ids ?? [])
        .filter(
          (link): link is { endpoint: string; stash_id: string } =>
            typeof link.endpoint === "string" &&
            link.endpoint !== "" &&
            typeof link.stash_id === "string" &&
            link.stash_id !== "",
        )
        .map((link) => ({ endpoint: link.endpoint, stashId: link.stash_id })),
    }));
}
