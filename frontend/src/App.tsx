import { lazy, Suspense, type ReactNode } from "react";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom";
import { Layout } from "./components/Layout";
import { Loading } from "./components/ui";

// Every page is its own chunk; React Flow and Recharts load only on the pages that use them.
const DashboardPage = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.DashboardPage })));
const WorkflowLibraryPage = lazy(() => import("./pages/WorkflowLibrary").then((m) => ({ default: m.WorkflowLibraryPage })));
const WorkflowBuilderPage = lazy(() => import("./pages/WorkflowBuilder").then((m) => ({ default: m.WorkflowBuilderPage })));
const ExecutionsPage = lazy(() => import("./pages/Executions").then((m) => ({ default: m.ExecutionsPage })));
const ExecutionDetailsPage = lazy(() => import("./pages/ExecutionDetails").then((m) => ({ default: m.ExecutionDetailsPage })));
const WorkerMonitorPage = lazy(() => import("./pages/WorkerMonitor").then((m) => ({ default: m.WorkerMonitorPage })));
const BenchmarkCenterPage = lazy(() => import("./pages/BenchmarkCenter").then((m) => ({ default: m.BenchmarkCenterPage })));

const page = (node: ReactNode) => <Suspense fallback={<Loading />}>{node}</Suspense>;

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: "/", element: page(<DashboardPage />) },
      { path: "/workflows", element: page(<WorkflowLibraryPage />) },
      { path: "/workflows/:id", element: page(<WorkflowBuilderPage />) },
      { path: "/executions", element: page(<ExecutionsPage />) },
      { path: "/executions/:id", element: page(<ExecutionDetailsPage />) },
      { path: "/workers", element: page(<WorkerMonitorPage />) },
      { path: "/benchmarks", element: page(<BenchmarkCenterPage />) },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
], { basename: import.meta.env.BASE_URL });

export default function App() {
  return <RouterProvider router={router} />;
}
