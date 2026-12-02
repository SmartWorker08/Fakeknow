// Select only a variant belonging to the requested video in a public post.
export function selectPublicMedia(data, post, media) {
  if (data?.id_str !== post || data.user?.protected) return null;
  const candidates = (data.mediaDetails || []).filter((item) => item.video_info?.variants?.length);
  const matched = media ? candidates.find((item) => item.media_url_https?.includes("/" + media + "/")) :
    candidates.length === 1 ? candidates[0] : null;
  const variants = matched?.video_info.variants || [];
  return variants.find((v) => /\.m3u8(?:\?|$)/.test(v.url))?.url ||
    variants.filter((v) => /\.mp4(?:\?|$)/.test(v.url)).sort((a, b) => a.bitrate - b.bitrate)[0]?.url || null;
}
