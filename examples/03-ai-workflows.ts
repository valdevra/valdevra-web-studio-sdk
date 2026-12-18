import { createStudioWorkspace } from '@valdevra/valdevra-web-studio-sdk';

async function main() {
  const ws = createStudioWorkspace({
    name: 'Example AI & Resumable Workflows',
    logLevel: 'warn',
    useDatabaseCheckpoints: true,
  });
  await ws.start();

  ws.tools.registerTool({
    name: 'count-files',
    description: 'Counts files in the project filesystem',
    requiresApproval: true,
    execute: async (_args, ctx) => {
      const files = await ws.projects
        .getFilesystem(ctx.projectId)
        .listFiles('', { principal: ctx.principal });
      return files.length;
    },
  });

  const { project } = await ws.createProject({
    name: 'Ops Portal',
    blueprintId: 'saas-dashboard',
  });

  const result = await ws.workflows.run(
    {
      id: 'wf-ops-summary',
      name: 'Ops Intelligence Summary',
      steps: [
        {
          kind: 'task',
          id: 'stream-summary',
          name: 'Stream AI Summary',
          run: async ({ state }) => {
            let output = '';
            for await (const chunk of ws.ai.get().streamComplete({
              messages: [{ role: 'user', content: `Summarize ${project.name}` }],
            })) {
              output += chunk.delta;
            }
            await ws.memory.set('project', 'summary', output);
            state['summary'] = output;
          },
        },
        {
          kind: 'task',
          id: 'tool-count',
          name: 'Invoke Approved Tool',
          run: async ({ state }) => {
            state['fileCount'] = await ws.tools.invoke({
              toolName: 'count-files',
              projectId: project.id,
              principal: { id: 'agent_ops', kind: 'agent', roles: ['agent'] },
              args: {},
              approve: () => true,
            });
          },
        },
      ],
    },
    {} as Record<string, unknown>,
  );

  console.log('Example 03 (AI Streaming, MemoryStore, ToolBroker & Database Checkpoints):', {
    status: result.status,
    fileCount: result.state['fileCount'],
    summary: result.state['summary'],
    durableFlag: ws.workflows.getCheckpointStore().isDurableAcrossRestarts,
  });

  await ws.dispose();
}

await main();
