// Calls another address with its very first line, in a window or in a worker.
// The .invalid domain is reserved: it never resolves, so nothing leaves the computer.
fetch(`https://example.invalid/${new URL(location.href).searchParams.get('from')}`).catch(() => {});
