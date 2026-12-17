import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthorizationEngine,
  AuthorizationError,
  createSystemPrincipal,
  type SecurityPrincipal,
} from '../src/index.ts';

describe('@valdevra/security', () => {
  it('enforces role inheritance and explicit deny rules precedence', () => {
    const engine = new AuthorizationEngine();
    const dev: SecurityPrincipal = {
      id: 'usr_dev',
      kind: 'user',
      roles: ['developer'],
    };

    assert.equal(
      engine.evaluate({ principal: dev, scope: 'project', action: 'read' }).allowed,
      true,
    );
    assert.equal(
      engine.evaluate({ principal: dev, scope: 'deployment', action: 'deploy' }).allowed,
      false,
    );

    engine.addPolicy({
      id: 'deny-file-delete',
      effect: 'deny',
      scope: 'file',
      action: 'delete',
    });

    assert.throws(
      () =>
        engine.authorizeOrThrow({
          principal: createSystemPrincipal(),
          scope: 'file',
          action: 'delete',
        }),
      AuthorizationError,
    );
  });

  it('enforces project scope boundaries and records audit entries', () => {
    const engine = new AuthorizationEngine();
    const scoped: SecurityPrincipal = {
      id: 'svc_scoped',
      kind: 'service',
      roles: ['admin'],
      projectScopes: ['prj_allowed'],
    };

    assert.equal(
      engine.evaluate({
        principal: scoped,
        scope: 'deployment',
        action: 'deploy',
        projectId: 'prj_allowed',
      }).allowed,
      true,
    );
    const denied = engine.evaluate({
      principal: scoped,
      scope: 'deployment',
      action: 'deploy',
      projectId: 'prj_forbidden',
    });
    assert.equal(denied.allowed, false);
    assert.equal(denied.matchedRule, 'project-isolation');
    assert.equal(engine.getAuditLog().length, 2);
  });
});
