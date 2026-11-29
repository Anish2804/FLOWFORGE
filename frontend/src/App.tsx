import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Loading } from "./components/ui";
import { ExecutionDetailsPage } from "./pages/ExecutionDetails";
import { ExecutionsPage } from "./pages/Executions";
import { WorkerMonitorPage } from "./pages/WorkerMonitor";
import { WorkflowLibraryPage } from "./pages/WorkflowLibrary";

// Heavy pages (React Flow, Recharts) are split into their own chunks.
const DashboardPage = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.DashboardPage })));
const BenchmarkCenterPage = lazy(() => import("./pages/BenchmarkCenter").then((m) => ({ default: m.BenchmarkCenterPage })));
const WorkflowBuilderPage = lazy(() => import("./pages/WorkflowBuilder").then((m) => ({ default: m.WorkflowBuilderPage })));

const lazyPage = (node: ReactNode) => <Suspense fallback={<Loading />}>{node}</Suspense>;

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: lazyPage(<DashboardPage />) },
      { path: "/workflows", element: <WorkflowLibraryPage /> },
      { path: "/workflows/:id", element: lazyPage(<WorkflowBuilderPage />) },
      { path: "/executions", element: <ExecutionsPage /> },
      { path: "/executions/:id", element: <ExecutionDetailsPage /> },
      { path: "/workers", element: <WorkerMonitorPage /> },
      { path: "/benchmarks", element: lazyPage(<BenchmarkCenterPage />) },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);

export default function App() {
  return <RouterProvider router={router} />;
}
