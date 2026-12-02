import { z } from "zod";

export const phoneHandle = z.string().regex(/^\+[1-9]\d{1,14}$/);
export const handle = z.union([phoneHandle, z.email()]).transform((value) => value.toLowerCase());
