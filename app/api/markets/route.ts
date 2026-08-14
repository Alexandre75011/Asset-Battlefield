import { getMarketDiscovery } from "../../marketAggregator";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const symbol = url.searchParams.get("symbol") ?? "";
  if (!symbol.trim()) {
    return Response.json(
      { error: "Enter an asset name or symbol." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await getMarketDiscovery(symbol);
    return Response.json(result, {
      headers: {
        "Cache-Control": "no-store, max-age=0",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Market discovery failed." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
