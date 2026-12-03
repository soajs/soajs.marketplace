'use strict';
/* global fetch, AbortSignal */

/**
 * @license
 * Copyright SOAJS All Rights Reserved.
 *
 * Use of this source code is governed by an Apache license that can be
 * found in the LICENSE file at the root of this repository
 */

/**
 * HTTP requests on Node's fetch, called as the request module was:
 *   request(options, cb), request(uri, options, cb), request.get/post/put/patch/del/delete/head(...)
 *   cb(error, response, body), response = {statusCode, statusMessage, headers, body}
 *
 * options: uri or url, method (GET), qs, headers, json, body, form, auth {user, pass}, timeout (ms)
 * - qs and form are encoded as request encoded them (a[0]=x for arrays, a[b]=x for objects, RFC 3986);
 *   a form is sent as application/x-www-form-urlencoded, whatever content-type was set;
 * - json: true sends accept: application/json, an object body as JSON, and parses the answer as JSON
 *   when it is JSON (otherwise the text, undefined when empty); json: object sends that object;
 * - redirects are followed for GET and HEAD only;
 * - a connection error is the system error (code ECONNREFUSED, ENOTFOUND...), a timeout an
 *   Error ETIMEDOUT with code ETIMEDOUT;
 * - the callback is called once, outside the promise, so an error it throws is not swallowed.
 */

function encode(value) {
	return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function stringify(obj, prefix, out) {
	if (obj === null || obj === undefined) {
		if (prefix && obj === null) {
			out.push(encode(prefix) + '=');
		}
		return out;
	}
	if (Array.isArray(obj)) {
		obj.forEach((value, i) => stringify(value, prefix + '[' + i + ']', out));
		return out;
	}
	if (typeof obj === 'object' && !(obj instanceof Date)) {
		Object.keys(obj).forEach((key) => stringify(obj[key], prefix ? prefix + '[' + key + ']' : key, out));
		return out;
	}
	let value = obj instanceof Date ? obj.toISOString() : String(obj);
	out.push(encode(prefix) + '=' + encode(value));
	return out;
}

function querystring(obj) {
	return stringify(obj, '', []).join('&');
}

function hasHeader(headers, name) {
	return Object.keys(headers).some((h) => h.toLowerCase() === name);
}

function responseHeaders(headers) {
	let result = {};
	headers.forEach((value, name) => {
		result[name] = value;
	});
	if (typeof headers.getSetCookie === 'function') {
		let cookies = headers.getSetCookie();
		if (cookies.length > 0) {
			result['set-cookie'] = cookies;
		}
	}
	return result;
}

function toOptions(uri, options, cb) {
	if (typeof options === 'function') {
		cb = options;
		options = {};
	}
	if (typeof uri === 'object' && uri !== null) {
		options = Object.assign({}, uri, options || {});
	} else {
		options = Object.assign({}, options || {}, {"uri": uri});
	}
	return {options, cb};
}

function send(options, cb) {
	let done = false;
	let finish = (error, response, body) => {
		if (done) {
			return;
		}
		done = true;
		process.nextTick(() => cb(error, response, body));
	};
	let url;
	let init = {};
	let json = !!options.json;
	try {
		url = new URL(options.uri || options.url);
		if (options.qs && Object.keys(options.qs).length > 0) {
			let q = querystring(options.qs);
			if (q) {
				url.search = url.search ? url.search + '&' + q : '?' + q;
			}
		}
		let method = (options.method || 'GET').toUpperCase();
		let headers = {};
		Object.keys(options.headers || {}).forEach((name) => {
			let value = options.headers[name];
			if (value !== undefined && value !== null) {
				headers[name] = Array.isArray(value) ? value.join(', ') : String(value);
			}
		});
		let body;
		if (options.form !== undefined) {
			body = typeof options.form === 'string' ? options.form : querystring(options.form);
			// as request did, a form is sent urlencoded whatever content-type was set
			let type = Object.keys(headers).find((h) => h.toLowerCase() === 'content-type');
			if (!type || !/^application\/x-www-form-urlencoded\b/.test(headers[type])) {
				if (type) {
					delete headers[type];
				}
				headers['content-type'] = 'application/x-www-form-urlencoded';
			}
		} else if (options.body !== undefined) {
			body = options.body;
		}
		if (json) {
			if (!hasHeader(headers, 'accept')) {
				headers.accept = 'application/json';
			}
			if (typeof options.json === 'object') {
				body = JSON.stringify(options.json);
				if (!hasHeader(headers, 'content-type')) {
					headers['content-type'] = 'application/json';
				}
			} else if (body !== undefined && options.form === undefined) {
				if (typeof body !== 'string' && !Buffer.isBuffer(body)) {
					body = JSON.stringify(body);
				} else if (typeof body === 'string') {
					body = JSON.stringify(body);
				}
				if (!hasHeader(headers, 'content-type')) {
					headers['content-type'] = 'application/json';
				}
			}
		} else if (body !== undefined && typeof body === 'object' && !Buffer.isBuffer(body)) {
			throw new Error('Argument error, options.body.');
		}
		if (options.auth && (options.auth.user || options.auth.username)) {
			let user = options.auth.user || options.auth.username;
			let pass = options.auth.pass || options.auth.password || '';
			headers.authorization = 'Basic ' + Buffer.from(user + ':' + pass).toString('base64');
		}
		init.method = method;
		init.headers = headers;
		if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
			init.body = body;
		}
		init.redirect = (method === 'GET' || method === 'HEAD') ? 'follow' : 'manual';
		if (options.timeout) {
			init.signal = AbortSignal.timeout(options.timeout);
		}
	} catch (e) {
		return finish(e);
	}
	fetch(url, init)
		.then((res) => res.text().then((text) => {
			let body = text;
			if (json) {
				try {
					body = JSON.parse(text);
				} catch (e) {
					body = text === '' ? undefined : text;
				}
			}
			let response = {
				"statusCode": res.status,
				"statusMessage": res.statusText,
				"headers": responseHeaders(res.headers),
				"body": body
			};
			finish(null, response, body);
		}))
		.catch((error) => {
			if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
				let e = new Error('ETIMEDOUT');
				e.code = 'ETIMEDOUT';
				return finish(e);
			}
			// fetch fails with "fetch failed" and the error of the connection as its cause
			if (error && error.cause !== undefined && error.cause !== null) {
				return finish(error.cause);
			}
			return finish(error);
		});
}

function request(uri, options, cb) {
	let params = toOptions(uri, options, cb);
	return send(params.options, params.cb);
}

function verb(method) {
	return (uri, options, cb) => {
		let params = toOptions(uri, options, cb);
		params.options.method = method;
		return send(params.options, params.cb);
	};
}

request.get = verb('GET');
request.head = verb('HEAD');
request.post = verb('POST');
request.put = verb('PUT');
request.patch = verb('PATCH');
request.del = verb('DELETE');
request.delete = verb('DELETE');
request.querystring = querystring;

module.exports = request;
