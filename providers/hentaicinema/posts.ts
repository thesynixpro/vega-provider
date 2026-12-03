import { Post, ProviderContext } from "../types";
import { site } from "./config";
import { posts, search } from "../extractors/site";

export const getPosts = async function ({ filter, page, providerValue, signal, providerContext }: {
  filter: string; page: number; providerValue: string; signal: AbortSignal; providerContext: ProviderContext;
}): Promise<Post[]> {
  return posts(site, filter, page, providerContext, signal);
};

export const getSearchPosts = async function ({ searchQuery, page, providerValue, signal, providerContext }: {
  searchQuery: string; page: number; providerValue: string; signal: AbortSignal; providerContext: ProviderContext;
}): Promise<Post[]> {
  return search(site, searchQuery, page, providerContext, signal);
};
