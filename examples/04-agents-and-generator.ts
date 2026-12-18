import {
  AUTONOMOUS_GENERATOR_STAGES,
  AgentEvaluator,
  AgentRecorder,
  AgentReplayer,
  createStudioWorkspace,
} from '@valdevra/valdevra-web-studio-sdk';

async function main() {
  const ws = createStudioWorkspace({
    name: 'Example Autonomous Agents & 30-Stage Generator',
    logLevel: 'warn',
  });
  await ws.start();

  const developer = {
    id: 'dev_example',
    kind: 'user' as const,
    roles: ['developer' as const],
  };

  // 1. Inspect capability-aware model routing (defaults to local deterministic contract stub).
  const route = ws.modelRouter.route({
    requiresTools: true,
    requiresStreaming: true,
    preferredLatencyTier: 'fast',
  });

  // 2. Register a gated tool and an autonomous LLM agent, plus trace recorder plugin.
  const recorder = new AgentRecorder({ id: 'example-04-trace' });
  ws.agentRuntime.usePlugin(recorder.createPlugin());

  ws.tools.registerTool({
    name: 'inspect-ledger-summary',
    description: 'Returns a deterministic summary count for the workspace project.',
    requiresApproval: true,
    execute: (input, ctx) => ({
      projectId: ctx.projectId,
      actor: ctx.principal.id,
      received: input,
      entries: 3,
    }),
  });

  ws.agents.register({
    id: 'ledger-auditor',
    name: 'Ledger Auditor',
    role: 'auditor',
    type: 'tool_using',
    instructions: 'Inspect the project ledger summary when requested.',
    allowedTools: ['inspect-ledger-summary'],
  });

  ws.agents.register({
    id: 'planner-worker',
    name: 'Planner Worker',
    role: 'planner',
    type: 'custom',
    allowedTools: [],
    handler: ({ objective }) => ({
      output: `Plan drafted for: ${objective}`,
      statePatch: { planned: true },
    }),
  });

  ws.agents.register({
    id: 'reviewer-worker',
    name: 'Reviewer Worker',
    role: 'reviewer',
    type: 'custom',
    allowedTools: [],
    handler: ({ objective, state }) => ({
      output: `Reviewed (${String(state['planned'])}): ${objective}`,
      statePatch: { reviewed: true },
    }),
  });

  const { project } = await ws.createProject({
    name: 'Ledger Seed',
    blueprintId: 'saas-dashboard',
  });

  // 3. Approval-gated single-agent execution (pause -> approve -> resume).
  const pausedAgentRun = await ws.agentRuntime.run({
    agentId: 'ledger-auditor',
    projectId: project.id,
    objective: '/tool inspect-ledger-summary {"period":"Q4"}',
    principal: developer,
  });

  if (pausedAgentRun.status !== 'waiting_approval' || !pausedAgentRun.pendingApproval) {
    throw new Error(`Expected agent pause for approval, got ${pausedAgentRun.status}`);
  }

  ws.agentApprovals.decide(pausedAgentRun.pendingApproval.id, {
    approved: true,
    decidedBy: developer.id,
    note: 'Approved in example 04.',
  });

  const completedAgentRun = await ws.agentRuntime.resume({
    approvalId: pausedAgentRun.pendingApproval.id,
    principal: developer,
  });

  // 4. Sequential multi-agent orchestration.
  const sequential = await ws.agentRuntime.runSequential({
    agentIds: ['planner-worker', 'reviewer-worker'],
    projectId: project.id,
    objective: 'Add monthly export endpoint',
    principal: developer,
  });

  // 5. Replay recorded trace and run deterministic evaluation.
  const trace = recorder.getTrace(completedAgentRun.sessionId);
  const replay = new AgentReplayer().replay(trace);
  const evalReport = new AgentEvaluator().evaluate({
    id: 'example-04-eval',
    name: 'Example 04 Regression Suite',
    cases: [
      {
        id: 'auditor-tool',
        description: 'Auditor completed after approval',
        status: completedAgentRun.status,
        actualOutput: completedAgentRun.output,
        expectedOutput: 'inspect-ledger-summary',
        expectedTools: ['inspect-ledger-summary'],
        actualTools: ['inspect-ledger-summary'],
      },
      {
        id: 'sequential-pipeline',
        description: 'Planner and reviewer completed in sequence',
        status: sequential.status,
        actualOutput: sequential.output,
        expectedOutput: 'Reviewed (true)',
      },
    ],
  });

  // 6. Run the 30-stage AutonomousAppGenerator in supervised mode (pause -> resume -> complete).
  const firstPause = await ws.autonomousGenerator.start({
    projectName: 'Acme Ledger',
    idea: 'Build a billing and invoice tracking dashboard with customer records and metrics.',
    mode: 'supervised',
    principal: developer,
  });

  const secondPause = await ws.autonomousGenerator.resume(firstPause.runId, {
    feedback: 'Keep the invoice domain model focused and strictly typed.',
  });

  const finalGen = await ws.autonomousGenerator.resume(secondPause.runId, {
    skipRemainingPauses: true,
  });

  console.log(
    JSON.stringify(
      {
        example: '04-agents-and-generator',
        routedModel: {
          providerId: route.provider.id,
          modelId: route.model.id,
          isTestStub: route.provider.isTestStub,
        },
        agentApprovalFlow: {
          initialStatus: pausedAgentRun.status,
          resumedStatus: completedAgentRun.status,
          toolCallsExecuted: completedAgentRun.toolCallsExecuted,
          output: completedAgentRun.output,
        },
        sequential: {
          status: sequential.status,
          iterations: sequential.iterations,
          mergedState: sequential.mergedState,
        },
        replay: {
          totalEntries: replay.totalEntries,
          nondeterministicCount: replay.nondeterministicCount,
        },
        evaluation: {
          passedCases: evalReport.passedCases,
          totalCases: evalReport.totalCases,
          passRate: evalReport.passRate,
        },
        autonomousGenerator: {
          catalogStages: AUTONOMOUS_GENERATOR_STAGES.length,
          firstPauseStatus: firstPause.status,
          firstPauseStageIndex: firstPause.currentStageIndex,
          secondPauseStageIndex: secondPause.currentStageIndex,
          teamSizeAtSecondPause: secondPause.team.length,
          finalStatus: finalGen.status,
          filesTouched: finalGen.filesTouched.length,
          deliveryImplemented: finalGen.deliveryReport?.implemented.length ?? 0,
          deliveryPartial: finalGen.deliveryReport?.partiallyImplemented.length ?? 0,
          deliveryUnimplemented: finalGen.deliveryReport?.unimplemented.length ?? 0,
          honestyNotice: finalGen.deliveryReport?.honestyNotice,
        },
      },
      null,
      2,
    ),
  );

  await ws.dispose();
}

await main();
