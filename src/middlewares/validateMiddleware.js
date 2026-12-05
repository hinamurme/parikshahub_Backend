// validate({ body, query, params }) - each a Zod schema. Parsed values replace
// the raw ones so controllers only ever see validated, typed input.
function validate(schemas) {
  return (req, res, next) => {
    try {
      if (schemas.params) req.params = schemas.params.parse(req.params);
      if (schemas.query) req.validatedQuery = schemas.query.parse(req.query);
      if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
      next();
    } catch (error) {
      next(error); // ZodError -> 400 in errorMiddleware
    }
  };
}

module.exports = { validate };
