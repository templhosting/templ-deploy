import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {chmodSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'

const cli = new URL('../cli.js', import.meta.url).pathname

function git(cwd, ...args) {
    return execFileSync('git', args, {cwd, encoding: 'utf8'}).trim()
}

function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'templ-deploy-erik-api-'))
    const origin = join(root, 'origin.git')
    const checkout = join(root, 'checkout')
    const bin = join(root, 'bin')
    execFileSync('git', ['init', '--bare', '--initial-branch=main', origin])
    execFileSync('git', ['init', '--initial-branch=main', checkout])
    git(checkout, 'config', 'user.name', 'Test')
    git(checkout, 'config', 'user.email', 'test@example.com')
    git(checkout, 'remote', 'add', 'origin', origin)
    mkdirSync(join(checkout, 'dep'))
    writeFileSync(join(checkout, '.templ.mjs'), `export default {
    options: {dir: '.', deps: ['dep'], depsDst: '/var/lib/pods/erik-api/src'},
    templs: {
        api: {host: 'runner@34.51.246.205', dst: '/var/lib/pods/erik-api/src/current'},
        web: {host: 'runner@34.51.246.205', dst: '/var/lib/pods/erik-api/src/static'},
        other: {host: 'runner@34.51.246.205', dst: '/tmp/unrelated'},
        samePathElsewhere: {host: 'localhost', dst: '/var/lib/pods/erik-api/src/current'},
        splitHost: {host: '34.51.246.205', user: 'runner', dst: '/var/lib/pods/erik-api/src/current'},
    },
}\n`)
    writeFileSync(join(checkout, 'dep', '.templ.mjs'), `export default {options: {dir: '.', dst: 'current'}}\n`)
    writeFileSync(join(checkout, 'dep', 'source.txt'), 'dependency\n')
    writeFileSync(join(checkout, 'source.txt'), 'base\n')
    git(checkout, 'add', '.templ.mjs', 'dep', 'source.txt')
    git(checkout, 'commit', '-m', 'base')
    const base = git(checkout, 'rev-parse', 'HEAD')
    git(checkout, 'push', '-u', 'origin', 'main')

    git(checkout, 'checkout', '-b', 'task/old')
    writeFileSync(join(checkout, 'source.txt'), 'old task branch\n')
    git(checkout, 'commit', '-am', 'old task work')

    git(checkout, 'checkout', 'main')
    writeFileSync(join(checkout, 'main.txt'), 'completed main work\n')
    git(checkout, 'add', 'main.txt')
    git(checkout, 'commit', '-m', 'advance main')
    git(checkout, 'push', 'origin', 'main')
    git(checkout, 'checkout', 'task/old')
    git(checkout, 'update-ref', 'refs/remotes/origin/main', base)
    git(checkout, 'remote', 'set-url', 'origin', 'git@github.com:helloerik-ai/api.git')

    mkdirSync(bin)
    const realGit = execFileSync('sh', ['-c', 'command -v git'], {encoding: 'utf8'}).trim()
    const gitWrapper = join(bin, 'git')
    writeFileSync(gitWrapper, `#!/bin/sh
if [ "$1" = fetch ] && [ "$2" = origin ] && [ "$3" = main ]; then
    exec ${JSON.stringify(realGit)} fetch ${JSON.stringify(origin)} main
fi
exec ${JSON.stringify(realGit)} "$@"
`)
    chmodSync(gitWrapper, 0o755)
    return {checkout, bin}
}

function deploy(fixture, ...args) {
    return spawnSync(process.execPath, [cli, ...args, '--dry'], {
        cwd: fixture.checkout,
        encoding: 'utf8',
        env: {...process.env, PATH: `${fixture.bin}:${process.env.PATH}`},
    })
}

test('old branches without a local guard cannot deploy either api-dev target', () => {
    const worktree = fixture()

    for (const target of ['api', 'web']) {
        const result = deploy(worktree, target)
        assert.notEqual(result.status, 0, `${target} unexpectedly succeeded`)
        assert.match(`${result.stdout}${result.stderr}`, /does not contain freshly fetched origin\/main/)
    }
})

test('both api-dev targets accept a branch containing freshly fetched main', () => {
    const worktree = fixture()
    git(worktree.checkout, 'checkout', '-b', 'task/current', 'main')

    for (const target of ['api', 'web']) {
        const result = deploy(worktree, target)
        assert.equal(result.status, 0, `${target} failed: ${result.stdout}${result.stderr}`)
        assert.match(result.stdout, /Dry run/)
    }
})

test('destination overrides and dependency deployment cannot bypass the guard', () => {
    const worktree = fixture()
    const attempts = [
        ['other', '--dst', '/var/lib/pods/erik-api/src/current'],
        ['other', '--deployDeps', 'all', '--depsOnly'],
        ['splitHost'],
    ]

    for (const args of attempts) {
        const result = deploy(worktree, ...args)
        assert.notEqual(result.status, 0, `${args.join(' ')} unexpectedly succeeded`)
        assert.match(`${result.stdout}${result.stderr}`, /does not contain freshly fetched origin\/main/)
    }
})

test('Git URL rewriting cannot disguise a different origin', () => {
    const worktree = fixture()
    git(worktree.checkout, 'config', `url.${join(worktree.checkout, '..', 'origin.git')}.insteadOf`, 'git@github.com:helloerik-ai/api.git')

    const result = spawnSync(process.execPath, [cli, 'api', '--dry'], {
        cwd: worktree.checkout,
        encoding: 'utf8',
    })
    assert.notEqual(result.status, 0)
    assert.match(`${result.stdout}${result.stderr}`, /checkout origin is not helloerik-ai\/api/)
})

test('the Erik path on an unrelated host remains a generic deployment', () => {
    const worktree = fixture()
    const result = deploy(worktree, 'samePathElsewhere')

    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
    assert.match(result.stdout, /Dry run/)
})
