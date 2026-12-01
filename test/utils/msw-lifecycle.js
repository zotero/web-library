export function setupMSWLifecycle(server) {
	const unhandledRequests = [];

	beforeAll(() => {
		server.listen({
			onUnhandledFrame: ({ frame, defaults }) => {
				const { request } = frame.data;
				unhandledRequests.push(`${request.method} ${request.url}`);
				defaults.error();
			},
		});
	});

	afterEach(() => {
		server.resetHandlers();
		try {
			expect(unhandledRequests).toEqual([]);
		} finally {
			unhandledRequests.length = 0;
		}
	});

	afterAll(() => server.close());
}
