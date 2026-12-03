"use strict";

const helper = require("../../helper.js");
const request = helper.requireModule('./lib/request.js');
const assert = require('assert');
const http = require('http');
const net = require('net');

// lib/request.js against a local server: what the server receives and what the callback gets
describe("Unit test for: lib - request", () => {
	let server = null;
	let base = null;
	let down = null;

	before((done) => {
		server = http.createServer((req, res) => {
			let chunks = [];
			req.on('data', (c) => chunks.push(c));
			req.on('end', () => {
				let u = new URL(req.url, 'http://x');
				let seen = {
					"method": req.method,
					"path": u.pathname,
					"search": u.search,
					"body": Buffer.concat(chunks).toString(),
					"ct": req.headers['content-type'] || null,
					"accept": req.headers.accept || null,
					"auth": req.headers.authorization || null,
					"key": req.headers.key || null
				};
				if (u.pathname === '/slow') {
					return setTimeout(() => res.end('late'), 500);
				}
				if (u.pathname === '/redirect') {
					res.writeHead(302, {"location": '/json'});
					return res.end();
				}
				if (u.pathname === '/text') {
					res.writeHead(200, {"content-type": 'text/plain'});
					return res.end('not json');
				}
				if (u.pathname === '/empty') {
					res.writeHead(204);
					return res.end();
				}
				res.writeHead(u.pathname === '/err' ? 500 : 200, {"content-type": 'application/json'});
				res.end(JSON.stringify({"result": u.pathname !== '/err', "data": seen}));
			});
		});
		server.listen(0, '127.0.0.1', () => {
			base = 'http://127.0.0.1:' + server.address().port;
			let s = net.createServer();
			s.listen(0, '127.0.0.1', () => {
				down = 'http://127.0.0.1:' + s.address().port;
				s.close(done);
			});
		});
	});
	after((done) => {
		server.close(done);
	});

	it("get with headers, qs (arrays as a[0]) and json", (done) => {
		let options = {
			"uri": base + '/json',
			"headers": {"key": 'k1'},
			"qs": {"types": ['service', 'endpoint'], "compact": true, "env": "dev x"},
			"json": true
		};
		request.get(options, (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(response.statusCode, 200);
			assert.strictEqual(response.headers['content-type'], 'application/json');
			assert.deepStrictEqual(response.body, body);
			assert.strictEqual(body.result, true);
			assert.strictEqual(body.data.method, 'GET');
			assert.strictEqual(body.data.search, '?types%5B0%5D=service&types%5B1%5D=endpoint&compact=true&env=dev%20x');
			assert.strictEqual(body.data.accept, 'application/json');
			assert.strictEqual(body.data.key, 'k1');
			done();
		});
	});

	it("post, put and delete with a json body", (done) => {
		request({"method": 'POST', "uri": base + '/json', "body": {"a": 1}, "json": true}, (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(body.data.method, 'POST');
			assert.strictEqual(body.data.body, '{"a":1}');
			assert.strictEqual(body.data.ct, 'application/json');
			request.put({"uri": base + '/json?x=1', "qs": {"y": 2}, "body": {"b": 2}, "json": true}, (error, response, body) => {
				assert.ifError(error);
				assert.strictEqual(body.data.method, 'PUT');
				assert.strictEqual(body.data.search, '?x=1&y=2');
				request({"method": 'DELETE', "uri": base + '/json', "json": true}, (error, response, body) => {
					assert.ifError(error);
					assert.strictEqual(body.data.method, 'DELETE');
					done();
				});
			});
		});
	});

	it("form with basic auth", (done) => {
		let options = {
			"method": 'POST',
			"uri": base + '/json',
			"auth": {"user": 'key', "pass": 'secret'},
			"form": {"grant_type": 'authorization_code', "code": 'a b+c'}
		};
		request(options, (error, response, body) => {
			assert.ifError(error);
			body = JSON.parse(body);
			assert.strictEqual(body.data.body, 'grant_type=authorization_code&code=a%20b%2Bc');
			assert.strictEqual(body.data.ct, 'application/x-www-form-urlencoded');
			assert.strictEqual(body.data.auth, 'Basic ' + Buffer.from('key:secret').toString('base64'));
			done();
		});
	});

	it("a form is sent urlencoded even with a json content-type, and its json answer parsed", (done) => {
		let options = {
			"method": 'POST',
			"uri": base + '/json',
			"json": true,
			"headers": {"Content-Type": 'application/json'},
			"form": {"grant_type": 'password', "username": 'u'}
		};
		request(options, (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(body.data.body, 'grant_type=password&username=u');
			assert.strictEqual(body.data.ct, 'application/x-www-form-urlencoded');
			assert.strictEqual(body.data.accept, 'application/json');
			done();
		});
	});

	it("a string uri without json answers the text", (done) => {
		request(base + '/text', (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(body, 'not json');
			done();
		});
	});

	it("json on a text or an empty answer", (done) => {
		request({"uri": base + '/text', "json": true}, (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(body, 'not json');
			request({"uri": base + '/empty', "json": true}, (error, response, body) => {
				assert.ifError(error);
				assert.strictEqual(response.statusCode, 204);
				assert.strictEqual(body, undefined);
				done();
			});
		});
	});

	it("an error status is an answer, not an error", (done) => {
		request({"uri": base + '/err', "json": true}, (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(response.statusCode, 500);
			assert.strictEqual(body.result, false);
			done();
		});
	});

	it("redirects are followed for get only", (done) => {
		request({"uri": base + '/redirect', "json": true}, (error, response, body) => {
			assert.ifError(error);
			assert.strictEqual(body.data.path, '/json');
			request({"method": 'POST', "uri": base + '/redirect', "json": true, "body": {}}, (error, response) => {
				assert.ifError(error);
				assert.strictEqual(response.statusCode, 302);
				done();
			});
		});
	});

	it("a timeout is an ETIMEDOUT error", (done) => {
		request({"uri": base + '/slow', "timeout": 100}, (error, response) => {
			assert.ok(error);
			assert.strictEqual(error.code, 'ETIMEDOUT');
			assert.strictEqual(response, undefined);
			done();
		});
	});

	it("a refused connection is the system error", (done) => {
		request({"uri": down + '/json', "json": true}, (error) => {
			assert.ok(error);
			assert.strictEqual(error.code, 'ECONNREFUSED');
			done();
		});
	});

	it("an invalid uri is an error", (done) => {
		request({"uri": 'not a uri', "json": true}, (error) => {
			assert.ok(error);
			done();
		});
	});

	it("the callback is called outside the promise", (done) => {
		let listeners = process.listeners('uncaughtException');
		process.removeAllListeners('uncaughtException');
		process.once('uncaughtException', (e) => {
			listeners.forEach((l) => process.on('uncaughtException', l));
			assert.strictEqual(e.message, 'thrown by the callback');
			done();
		});
		request({"uri": base + '/json', "json": true}, () => {
			throw new Error('thrown by the callback');
		});
	});
});
