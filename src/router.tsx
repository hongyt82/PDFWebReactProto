import { createBrowserRouter } from "react-router-dom";
import HomePage from "./pages/HomePage";
import EditorPage from "./pages/EditorPage";
import ViewerPage from "./pages/ViewerPage";
import NotFoundPage from "./pages/NotFoundPage";

export const router = createBrowserRouter([
    { path: "/", element: <HomePage /> },
    // 원하는 진입 경로
    { path: "/e-link/editor", element: <EditorPage /> },
    { path: "/e-link/viewer", element: <ViewerPage /> },
    { path: "*", element: <NotFoundPage /> },
]);
