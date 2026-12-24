// The session token is sent with every call. goo gives it out on /request
// and it only works for anything beyond /session once the operator approves.
export const TOKEN_HEADER = "X-Session-Token";

export type SessionStatus = "pending" | "approved" | "denied" | "revoked";

export interface ApiResult<T = unknown> {
	ok: boolean;
	status: number;
	message: string;
	data?: T;
}

async function request<T>(
	method: string,
	path: string,
	token: string | null,
	body?: unknown,
): Promise<ApiResult<T>> {
	const headers: Record<string, string> = {};
	if (token) headers[TOKEN_HEADER] = token;
	if (body !== undefined) headers["Content-Type"] = "application/json";

	let res: Response;
	try {
		res = await fetch(`/api${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
			cache: "no-store",
		});
	} catch {
		return { ok: false, status: 0, message: "Can't reach the robot" };
	}

	let data: any;
	try {
		data = await res.json();
	} catch {
		data = undefined;
	}
	return {
		ok: res.ok,
		status: res.status,
		message: typeof data?.message === "string" ? data.message : res.statusText,
		data,
	};
}

export const api = {
	request: (name: string) =>
		request<{ token: string; status: SessionStatus }>("POST", "/request", null, { name }),
	session: (token: string) => request<{ status: SessionStatus }>("PUT", "/session", token),
	release: (token: string) => request("PUT", "/release", token),
	collect: (token: string, id: number) => request("POST", "/collection", token, { id }),
	dispense: (token: string, x: number, y: number) =>
		request("POST", "/dispense", token, { x, y }),
	goTo: (token: string, x: number, y: number) => request("PUT", "/goto", token, { x, y }),
	setBowlSpeed: (token: string, speed: number) => request("PUT", "/bowl", token, { speed }),
};
