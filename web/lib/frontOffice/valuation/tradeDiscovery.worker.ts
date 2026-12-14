import { discoverTrades, type DiscoveryRequest } from "./tradeDiscovery";

// Keep the daily lineup and free-agent solves off the browser's UI thread.
self.onmessage = (event: MessageEvent<DiscoveryRequest>) => {
  self.postMessage(discoverTrades(event.data));
};
