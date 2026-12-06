import { z } from "zod";

export const canvasErrorSchema = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string(), statusCode: z.number().int() }),
  requestId: z.string(),
});
