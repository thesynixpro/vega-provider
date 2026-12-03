import { EpisodeLink, ProviderContext } from "../types";
import { episodes } from "../extractors/site";

export const getEpisodes = async function ({ url, providerContext }: {
  url: string; providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  return episodes(url, providerContext);
};
