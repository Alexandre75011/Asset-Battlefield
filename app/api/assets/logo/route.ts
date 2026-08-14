const ALLOWED_LOGO_HOSTS = new Set([
  "assets.coingecko.com",
  "coin-images.coingecko.com",
  "static.coinpaprika.com",
  "static.coingecko.com",
]);

function safeSource(value: string | null) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    if (!ALLOWED_LOGO_HOSTS.has(url.hostname)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const source = safeSource(requestUrl.searchParams.get("src"));
  if (!source) {
    return new Response("Invalid logo source", { status: 400 });
  }

  try {
    const upstream = await fetch(source, {
      headers: { Accept: "image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8" },
    });

    if (!upstream.ok) {
      return new Response("Logo unavailable", { status: 502 });
    }

    const contentType = upstream.headers.get("content-type") ?? "image/png";
    if (!contentType.startsWith("image/")) {
      return new Response("Invalid logo content", { status: 415 });
    }

    const body = await upstream.arrayBuffer();
    return new Response(body, {
      headers: {
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "Content-Type": contentType,
      },
    });
  } catch {
    return new Response("Logo fetch failed", { status: 502 });
  }
}
