export type AssetId = string;

export type AssetCandidate = {
  coinId: string;
  logoUrl?: string;
  marketCapRank: number | null;
  name: string;
  symbol: string;
};

export type TrackedAsset = {
  id: AssetId;
  coinId: string;
  logoUrl?: string;
  symbol: string;
  name: string;
  tagline: string;
  glyph: string;
  accent: string;
  accentRgb: string;
  startPrice: number;
  priceDecimals: number;
  venueCount: number;
  venueNames: string[];
  topVenueNames: string[];
};

const COLORS = [
  ["#12cbd0", "18, 203, 208"],
  ["#f5a340", "245, 163, 64"],
  ["#8fa7ff", "143, 167, 255"],
  ["#b67cff", "182, 124, 255"],
  ["#d7e0e4", "215, 224, 228"],
  ["#d6bd62", "214, 189, 98"],
  ["#7ed997", "126, 217, 151"],
  ["#ed6f7a", "237, 111, 122"],
] as const;

const KNOWN_GLYPHS: Record<string, string> = {
  BTC: "₿",
  DOGE: "Ð",
  ETH: "Ξ",
  IOTX: "I",
  SOL: "S",
  XRP: "X",
};

const KNOWN_LOGO_URLS: Record<string, string> = {
  AAVE: "https://static.coinpaprika.com/coin/aave-new/logo.png",
  ADA: "https://static.coinpaprika.com/coin/ada-cardano/logo.png",
  AVAX: "https://static.coinpaprika.com/coin/avax-avalanche/logo.png",
  BCH: "https://static.coinpaprika.com/coin/bch-bitcoin-cash/logo.png",
  BNB: "https://static.coinpaprika.com/coin/bnb-binance-coin/logo.png",
  BTC: "https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png",
  DOGE: "https://coin-images.coingecko.com/coins/images/5/large/dogecoin.png",
  DOT: "https://static.coinpaprika.com/coin/dot-polkadot/logo.png",
  ETH: "https://coin-images.coingecko.com/coins/images/279/large/ethereum.png",
  IOTX: "/iotex-logo.png",
  LINK: "https://static.coinpaprika.com/coin/link-chainlink/logo.png",
  LTC: "https://static.coinpaprika.com/coin/ltc-litecoin/logo.png",
  NEAR: "https://static.coinpaprika.com/coin/near-near-protocol/logo.png",
  SOL: "https://coin-images.coingecko.com/coins/images/4128/large/solana.png",
  SUI: "https://static.coinpaprika.com/coin/sui-sui/logo.png",
  TRX: "https://static.coinpaprika.com/coin/trx-tron/logo.png",
  UNI: "https://static.coinpaprika.com/coin/uni-uniswap/logo.png",
  XRP: "https://coin-images.coingecko.com/coins/images/44/large/xrp-symbol-white-128.png",
};

const QUICK_PICK_CANDIDATES: AssetCandidate[] = [
  { coinId: "iotex", symbol: "IOTX", name: "IoTeX", marketCapRank: null },
  { coinId: "bitcoin", symbol: "BTC", name: "Bitcoin", marketCapRank: 1 },
  { coinId: "ethereum", symbol: "ETH", name: "Ethereum", marketCapRank: 2 },
  { coinId: "solana", symbol: "SOL", name: "Solana", marketCapRank: 5 },
  { coinId: "ripple", symbol: "XRP", name: "XRP", marketCapRank: 4 },
  { coinId: "dogecoin", symbol: "DOGE", name: "Dogecoin", marketCapRank: 9 },
  { coinId: "binancecoin", symbol: "BNB", name: "BNB", marketCapRank: null },
  { coinId: "cardano", symbol: "ADA", name: "Cardano", marketCapRank: null },
  { coinId: "chainlink", symbol: "LINK", name: "Chainlink", marketCapRank: null },
  { coinId: "avalanche-2", symbol: "AVAX", name: "Avalanche", marketCapRank: null },
  { coinId: "sui", symbol: "SUI", name: "Sui", marketCapRank: null },
  { coinId: "tron", symbol: "TRX", name: "TRON", marketCapRank: null },
  { coinId: "polkadot", symbol: "DOT", name: "Polkadot", marketCapRank: null },
  { coinId: "litecoin", symbol: "LTC", name: "Litecoin", marketCapRank: null },
  { coinId: "bitcoin-cash", symbol: "BCH", name: "Bitcoin Cash", marketCapRank: null },
  { coinId: "near", symbol: "NEAR", name: "NEAR", marketCapRank: null },
  { coinId: "uniswap", symbol: "UNI", name: "Uniswap", marketCapRank: null },
  { coinId: "aave", symbol: "AAVE", name: "Aave", marketCapRank: null },
];

const FEATURED_TAGLINES: Record<string, string> = {
  IOTX: "DePIN & machine economy",
  BTC: "The original crypto asset",
  ETH: "Programmable settlement layer",
  SOL: "High-speed onchain markets",
  XRP: "Global payment liquidity",
  DOGE: "Community-powered momentum",
  BNB: "Exchange-powered ecosystem",
  ADA: "Research-led proof of stake",
  LINK: "Decentralized oracle network",
  AVAX: "Multichain smart contracts",
  SUI: "Object-centric layer one",
  TRX: "High-throughput settlement",
  DOT: "Interoperable multichain network",
  LTC: "Fast peer-to-peer payments",
  BCH: "Peer-to-peer electronic cash",
  NEAR: "Chain-abstraction ecosystem",
  UNI: "Decentralized exchange liquidity",
  AAVE: "Onchain lending markets",
};

const FALLBACK_PRICES: Record<string, number> = {
  IOTX: 0.00266,
  BTC: 100_000,
  ETH: 4_000,
  SOL: 180,
  XRP: 3,
  DOGE: 0.2,
};

function hashSymbol(symbol: string) {
  return [...symbol].reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 7);
}

function priceDecimals(price: number) {
  if (price >= 1_000) return 2;
  if (price >= 1) return 4;
  if (price >= 0.01) return 5;
  if (price >= 0.0001) return 7;
  return 9;
}

export function createTrackedAsset(
  candidate: AssetCandidate,
  market?: {
    price?: number;
    venueNames?: string[];
    topVenueNames?: string[];
  },
): TrackedAsset {
  const symbol = candidate.symbol.toUpperCase();
  const color = COLORS[hashSymbol(symbol) % COLORS.length];
  const startPrice = market?.price && market.price > 0
    ? market.price
    : FALLBACK_PRICES[symbol] ?? 1;
  return {
    id: candidate.coinId || symbol.toLowerCase(),
    coinId: candidate.coinId || symbol.toLowerCase(),
    logoUrl: candidate.logoUrl ?? KNOWN_LOGO_URLS[symbol],
    symbol,
    name: candidate.name || symbol,
    tagline: FEATURED_TAGLINES[symbol] ?? "Live spot-market liquidity",
    glyph: KNOWN_GLYPHS[symbol] ?? symbol.slice(0, 1),
    accent: color[0],
    accentRgb: color[1],
    startPrice,
    priceDecimals: priceDecimals(startPrice),
    venueCount: market?.venueNames?.length ?? 0,
    venueNames: market?.venueNames ?? [],
    topVenueNames: market?.topVenueNames ?? [],
  };
}

export const QUICK_PICK_PAGE_SIZE = 6;

export const TRACKABLE_ASSETS: readonly TrackedAsset[] = QUICK_PICK_CANDIDATES.map((candidate) =>
  createTrackedAsset(candidate),
);

export const QUICK_PICK_PAGE_COUNT = Math.ceil(TRACKABLE_ASSETS.length / QUICK_PICK_PAGE_SIZE);

export const DEFAULT_ASSET_IDS: AssetId[] = ["iotex"];

export function getTrackedAsset(id: AssetId, assets: readonly TrackedAsset[] = TRACKABLE_ASSETS) {
  return assets.find((asset) => asset.id === id) ?? TRACKABLE_ASSETS[0];
}
