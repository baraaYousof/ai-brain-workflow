#!/usr/bin/env node

import { runGatewayPreflightCli } from "../src/benchmark/gateway-preflight-cli.mjs";

process.exitCode = await runGatewayPreflightCli({ arguments_: process.argv.slice(2) });
