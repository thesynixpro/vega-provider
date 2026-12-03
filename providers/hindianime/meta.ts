import { Info, ProviderContext } from "../types";
import { site } from "./config";
import { meta } from "../extractors/site";

export const getMeta = async function ({ link, providerContext }: {
  link: string; providerContext: ProviderContext;
}): Promise<Info> {
  return meta(site, link, providerContext);
};
