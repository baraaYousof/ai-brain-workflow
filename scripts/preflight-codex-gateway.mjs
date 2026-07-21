#!/usr/bin/env node
import { runCodexGatewayPreflightCli } from "../src/benchmark/codex-gateway-preflight-cli.mjs";

process.exitCode = await runCodexGatewayPreflightCli({ arguments_: process.argv.slice(2) });
