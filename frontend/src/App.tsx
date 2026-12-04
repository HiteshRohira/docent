import { createBrowserRouter, Navigate, RouterProvider, useLocation } from 'react-router'
import { AppShell } from '@/components/app-shell'
import { ErrorPanel } from '@/components/error-boundary'
import { ConversationPage } from '@/pages/conversation'
import { NewChatPage } from '@/pages/new-chat'

// Both pages are in the main bundle. The thread view is small (~60 KB), and lazy-loading it
// meant a blank main pane for a few frames the first time a chat opened.

/** A fresh page on every visit, even from "/" itself (Cmd+Shift+O, the New chat button). */
function NewChatRoute() {
  return <NewChatPage key={useLocation().key} />
}

const router = createBrowserRouter([
  {
    element: <AppShell />,
    errorElement: (
      <div className="h-dvh">
        <ErrorPanel onRetry={() => window.location.reload()} />
      </div>
    ),
    children: [
      { index: true, element: <NewChatRoute /> },
      {
        path: 'c/:conversationId',
        element: <ConversationPage />,
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
])

export default function App() {
  return <RouterProvider router={router} />
}
