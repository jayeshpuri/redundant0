// Test preload: every non-loopback connection or DNS lookup is refused and
// recorded (one host per line in LOOPBACK_ONLY_MARKER). Unlike no-network.cjs,
// this sits under fetch, ethers' node:http client and raw sockets alike.
const dns = require("node:dns");
const fs = require("node:fs");
const net = require("node:net");

const marker = process.env.LOOPBACK_ONLY_MARKER;
const local = (host) => !host || host === "localhost" || host === "::1" || /^127\./.test(host);
const record = (host) => {
    if (marker) fs.appendFileSync(marker, `${host}\n`);
    return new Error(`loopback-only: blocked ${host}`);
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
    const options = typeof args[0] === "object" && args[0] !== null ? args[0] : { port: args[0], host: args[1] };
    if (!options.path && !local(options.host)) {
        const error = record(options.host);
        process.nextTick(() => this.destroy(error));
        return this;
    }
    return connect.apply(this, args);
};

const lookup = dns.lookup;
dns.lookup = function (host, ...rest) {
    const callback = rest[rest.length - 1];
    if (!local(host)) return process.nextTick(() => callback(record(host)));
    return lookup.call(this, host, ...rest);
};
