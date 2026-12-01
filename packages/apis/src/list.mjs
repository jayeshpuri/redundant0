#!/usr/bin/env node
/** Print the endpoint metadata (name, path, default port, price) as JSON. */
import { endpoints } from "./registry.mjs";

console.log(
    JSON.stringify(
        endpoints.map(({ name, path, port, description, price }) => ({
            name,
            path,
            port,
            description,
            price,
        })),
    ),
);
