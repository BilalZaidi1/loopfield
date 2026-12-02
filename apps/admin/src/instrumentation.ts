import type { Instrumentation } from 'next';
import { reportServerError, wasReported } from '@/lib/error-tracking';

/**
 * Server errors that Next.js catches (pages, route handlers, server actions, the proxy) go to PostHog error
 * tracking, with the route's file path (`/runners/[id]`, never the runner's id), its kind and the error digest that
 * the error page shows staff as the reference. Database faults that rpc() already reported are not sent again.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (wasReported(error)) return;
  const digest = typeof error === 'object' && error !== null && 'digest' in error ? String((error as { digest: unknown }).digest) : undefined;
  await reportServerError(
    error,
    { route: context.routePath, route_type: context.routeType, method: request.method, ...(digest ? { digest } : {}) },
    { handled: false }
  );
};
