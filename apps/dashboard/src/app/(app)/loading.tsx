export default function Loading() {
  return (
    <div role="status" className="pulse">
      <span className="sr-only">Loading</span>
      <div className="h-9 w-64 max-w-full rounded-ui bg-bg-2" />
      <div className="mt-3 h-5 w-96 max-w-full rounded-ui bg-bg-2" />
      <div className="mt-8 divide-y divide-line border-y border-line">
        {['a', 'b', 'c', 'd', 'e', 'f'].map((row) => (
          <div key={row} className="flex justify-between gap-8 py-5">
            <div className="h-4 w-2/5 rounded-ui bg-bg-2" />
            <div className="h-4 w-1/6 rounded-ui bg-bg-2" />
          </div>
        ))}
      </div>
    </div>
  );
}
