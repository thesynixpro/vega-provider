import { Stream, ProviderContext } from "../types";
import { streams } from "../extractors/site";

export const getStream = async function ({ link, type, signal, providerContext, isDownload }: {
  link: string; type: string; signal?: AbortSignal; providerContext: ProviderContext; isDownload?: boolean;
}): Promise<Stream[]> {
  return streams(link, providerContext, signal);
};
