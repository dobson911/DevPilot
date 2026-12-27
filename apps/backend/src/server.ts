import { fileURLToPath } from 'node:url'
import Fastify from "fastify";
import { openProjects, projectIdPattern } from './projects.js'

const app = Fastify({
  logger: true
});

app.get("/api/health", async () => {
  return {
    status: "ok",
    application: "DevPilot",
    version: "0.1.0",
    timestamp: new Date().toISOString()
  };
});

const projects = openProjects(process.env.DEVPILOT_DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url)))
app.addHook('onClose', async () => projects.close())

app.get('/api/projects', async () => projects.list())

app.get<{ Params: { id: string } }>('/api/projects/:id', async (request, reply) => {
  const { id } = request.params
  const project = projectIdPattern.test(id) ? projects.get(id) : undefined
  return project ?? reply.code(404).send({ message: 'Projekt nicht gefunden.' })
})

app.post('/api/projects', async (request, reply) => {
  const body = request.body
  const name = typeof body === 'object' && body !== null && 'name' in body && typeof body.name === 'string'
    ? body.name.trim()
    : ''
  if (name.length === 0 || name.length > 100 || /[\u0000-\u001f\u007f]/u.test(name)) {
    return reply.code(400).send({ message: 'Der Projektname muss 1 bis 100 Zeichen enthalten.' })
  }

  const project = projects.create(name)
  return reply.code(201).header('Location', `/api/projects/${project.id}`).send(project)
})

const start = async () => {
  try {
    await app.listen({
      port: 3000,
      host: "127.0.0.1"
    });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
};

start();