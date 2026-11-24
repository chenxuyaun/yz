import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import HomeDashboard from "./HomeDashboard";

const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomeDashboard,
});

const pageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/$pageId",
  component: HomeDashboard,
});

const routeTree = rootRoute.addChildren([indexRoute, pageRoute]);

export const appRouter = createRouter({
  routeTree,
  defaultNotFoundComponent: HomeDashboard,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof appRouter;
  }
}
