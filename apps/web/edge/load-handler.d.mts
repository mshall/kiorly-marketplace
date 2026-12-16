export type EdgeResult = { uri?: string; statusCode?: number; headers?: Record<string, { value: string }> };
export const EDGE_FILE: string;
export function loadEdgeHandler(file?: string): (event: { request: { uri: string; querystring?: Record<string, unknown> } }) => EdgeResult;
export function edgeFor(handler: ReturnType<typeof loadEdgeHandler>, url: string): EdgeResult;
