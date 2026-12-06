/** Parse req.body (or query) with a zod schema; ZodErrors become 400 with field errors. */
export const validate = (schema, source = 'body') => async (req, res, next) => {
  const parsed = await schema.parseAsync(req[source] ?? {}); // async: the password policy is read from settings
  if (source === 'body') req.body = parsed;
  else req.validated = { ...(req.validated || {}), [source]: parsed };
  next();
};
