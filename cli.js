#!/usr/bin/env node
import { deploy } from "./deploy.js";

try {
    await deploy()
} catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
}
