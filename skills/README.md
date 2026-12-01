# Agent skills

This folder contains agent skills for [Claude Code](https://docs.claude.com/en/docs/claude-code) that let an AI agent drive Rustyman.

## rustyman-network-testing

Teaches the agent to use Rustyman as a programmable MITM proxy through its REST API (`127.0.0.1:8081`):

- read and filter the traffic log to assert what an app actually sent and received;
- configure Map Local / Map Remote / header rules to mock responses, override status codes and redirect traffic;
- mock individual GraphQL operations on a shared endpoint via a small Node sidecar (`sidecar/gql_mock_router.js`, no npm dependencies) that is enabled and disabled per operation at runtime.

## Installation

Copy the skill folder into your user skills directory:

```sh
cp -r skills/rustyman-network-testing ~/.claude/skills/
```

Claude Code picks the skill up automatically in new sessions. The sidecar keeps its runtime state in `sidecar_state.json` next to the script; that file is local and is not part of the repository.
