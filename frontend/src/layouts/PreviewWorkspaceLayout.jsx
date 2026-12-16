import { Suspense } from 'react';
import { Outlet } from 'react-router';
import RouteLoadingFallback from '../components/RouteLoadingFallback.jsx';
import { PreviewWorkspaceProvider } from '../contexts/PreviewWorkspaceContext.jsx';

function PreviewWorkspaceLayout() {
  return (
    <PreviewWorkspaceProvider>
      <Suspense fallback={<RouteLoadingFallback message="Loading workspace..." />}>
        <Outlet />
      </Suspense>
    </PreviewWorkspaceProvider>
  );
}

export default PreviewWorkspaceLayout;
