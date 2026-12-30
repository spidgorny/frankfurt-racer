export const STATIC_SITE = process.env.NEXT_PUBLIC_STATIC_EXPORT === "true";
export const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || "";
/** Next prefixes its chunks, but fetch, plain links and workers need the deployment path too. */
export const assetPath = (path: `/${string}`) => `${BASE_PATH}${path}`;
