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
