// Netlify Function: the whole store backend (API + uploaded images/videos).
// Data lives in Netlify Blobs. Set ADMIN_PASSWORD in Netlify's environment variables.
import { getStore } from "@netlify/blobs";
import { handle } from "../../lib/app.mjs";

export default async (req, context) => {
  const store = getStore({ name: "q8milli-store", consistency: "strong" });
  return handle(req, { store, env: { ADMIN_PASSWORD: process.env.ADMIN_PASSWORD || "" }, ip: context.ip });
};

export const config = {
  path: ["/api/*", "/uploads/*"],
};
