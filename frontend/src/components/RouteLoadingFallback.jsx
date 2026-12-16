function RouteLoadingFallback({ message = 'Loading workspace...' }) {
  return (
    <div className="st-placeholder" role="status" aria-live="polite">
      {message}
    </div>
  );
}

export default RouteLoadingFallback;
