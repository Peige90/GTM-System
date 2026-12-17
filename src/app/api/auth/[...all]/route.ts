import { getAuth } from "@/server/auth/auth";

// Better Auth handler. Disabled paths answer 404; the rest enforce their own session checks.
export function GET(request: Request) {
  return getAuth().handler(request);
}

export function POST(request: Request) {
  return getAuth().handler(request);
}
