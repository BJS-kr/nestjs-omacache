import { Cache } from "../cache.legacy";
import { DefaultStorage } from "../default.storage";

export const defaultStorage = new DefaultStorage();
export const InMemCache = Cache({ storage: defaultStorage });
