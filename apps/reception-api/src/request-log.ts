// The query of /agent/visits holds the caller's name and phone number, so no query is logged (as in Horarium).
export const LOG_SERIALIZERS = {
  req: (req: { method: string; url: string; ip?: string }) => ({
    method: req.method,
    url: req.url.split("?")[0],
    remoteAddress: req.ip,
  }),
};
