interface Channel {
  id: string;
  name: string;
}

// Fetch all subscriptions using the access token from the phone.
// Paginates through all pages automatically.
export async function fetchSubscriptions(accessToken: string): Promise<Channel[]> {
  const channels: Channel[] = [];
  let pageToken: string | undefined;

  do {
    const url = new URL('https://www.googleapis.com/youtube/v3/subscriptions');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('mine', 'true');
    url.searchParams.set('maxResults', '50');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const err = await res.json() as any;
      throw new Error(`YouTube API error: ${err.error?.message ?? res.status}`);
    }

    const data = await res.json() as any;

    for (const item of data.items ?? []) {
      channels.push({
        id:   item.snippet.resourceId.channelId,
        name: item.snippet.title,
      });
    }

    pageToken = data.nextPageToken;
  } while (pageToken);

  return channels;
}
