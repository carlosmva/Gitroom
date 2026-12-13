/** Turns an HttpClient failure into the message the backend sent, or a plain fallback. */
export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'status' in error && error.status === 0) {
    return 'Cannot reach the Gitroom backend at 127.0.0.1:8787. Another process may be using the port.';
  }
  if (error && typeof error === 'object' && 'error' in error) {
    const response = error.error;
    if (response && typeof response === 'object' && 'error' in response && typeof response.error === 'string') {
      return response.error;
    }
  }
  return 'The request could not be completed.';
}
