// Standard LSP work-done progress. Clients that did not advertise
// window.workDoneProgress receive a no-op reporter from vscode-languageserver.

export async function withWorkDoneProgress(connection, title, work) {
    let reporter = null;
    try {
        reporter = await connection.window.createWorkDoneProgress();
        reporter.begin(title, 0);
    } catch {
        reporter = null;
    }
    const report = (percentage, message) => {
        if (!reporter) {
            return;
        }
        try {
            if (typeof percentage === "number" && message) {
                reporter.report(percentage, message);
            } else if (typeof percentage === "number") {
                reporter.report(percentage);
            } else if (percentage) {
                reporter.report(String(percentage));
            }
        } catch {
            // Progress is best-effort; the underlying task still runs.
        }
    };
    try {
        return await work(report);
    } finally {
        try {
            reporter?.done();
        } catch {
            // Ignore a client that already cancelled or closed the token.
        }
    }
}
