// The gate of a branch and its load. Each step is a line of test/load/gate.sh, so it can also be run by hand:
// see test/load/README.md. The first red step stops the run, and the report says which one it was.
def gate(String title, String step) {
  stage(title) { sh "test/load/gate.sh ${step}" }
}

pipeline {
  agent { label 'docker' }
  options {
    skipDefaultCheckout()
    // The load has a network with fixed addresses, and two at once would spoil the figures of each other.
    disableConcurrentBuilds()
    // Each step can wait an hour for the lock of a shared machine.
    timeout(time: 12, unit: 'HOURS')
  }
  environment {
    RUN_ID = "${env.JOB_NAME}-${env.BUILD_NUMBER}".toLowerCase()
    REPORT_DIR = "${env.WORKSPACE}/report"
    // Branch already audited: a job whose branches start from another one says it in this parameter.
    GATE_BASE = "${params.GATE_BASE ?: 'origin/main'}"
    // Its limits are in test/load/limits/server.json.
    LOAD_SITE = 'server'
  }
  stages {
    stage('Checkout') {
      steps {
        // First of all: if this stage fails, the report must not be the one of another run.
        deleteDir()
        script {
          // These reach a shell: only what a Git name or a number can have.
          if (![params.COMMIT, params.BENCH, params.BRANCH, env.GATE_BASE].every { it ==~ /[A-Za-z0-9._\/-]+/ && !it.startsWith('-') }) error('Wrong branch or commit')
          if (!(params.PROFILE in ['short', 'long', 'none']) || !(params.SOAK_MINUTES ==~ /0|[1-9]\d{0,2}/)) error('Wrong profile')
          if (params.PROFILE == 'none' && params.SOAK_MINUTES != '0') error('The soak needs the load: it uses its image')
          currentBuild.displayName = "#${env.BUILD_NUMBER} ${params.BRANCH}"
        }
        sh '''
          set -eu
          git init -q . && git remote add origin file:///repo && git fetch -q origin '+refs/heads/*:refs/remotes/origin/*'
          git checkout -q --detach "$COMMIT"
          mkdir -p report
          # A branch from before this bench is measured with the scenarios of another one.
          if [ ! -f test/load/gate.sh ]; then
            git archive "$BENCH" test/load | tar -x
            echo "scenarios of $(git rev-parse --short "$BENCH")" > report/bench.txt
          fi
          git log -1 --format='%h %s' | tee report/commit.txt
          if git cat-file -e "$GATE_BASE:test/load/gate.sh" 2>/dev/null; then
            git diff --name-only "$GATE_BASE...HEAD" -- Jenkinsfile test/load test/support package.json .gitleaks.toml .gitleaksignore 'vitest*' 'eslint*' 'tsconfig*' > report/changed.txt
          fi
        '''
      }
    }
    stage('Gate') {
      steps {
        script {
          gate('Prepare', 'prepare')
          // The tests go alone: some of them have deadlines of seconds.
          parallel(
            types: { gate('Types', 'types') },
            lint: { gate('Lint', 'lint') },
            build: { gate('Build', 'build') },
            failFast: true,
          )
          gate('Unit tests', 'unit')
          gate('Integration tests', 'integration')
          gate('Image from zero', 'image')
          gate('Secrets', 'secrets')
          gate('Dependencies', 'dependencies')
          if (params.PROFILE != 'none') gate('Load', "load ${params.PROFILE}")
          if (params.PROFILE != 'none' && params.SOAK_MINUTES != '0') gate('Soak', "soak ${params.SOAK_MINUTES}")
        }
      }
    }
  }
  post {
    always {
      sh '''
        test/load/gate.sh clean || true
        docker image prune -f >/dev/null || true
        docker builder prune -f --max-used-space 12GB >/dev/null || true
        node test/load/report.mjs "$REPORT_DIR"
      '''
      archiveArtifacts artifacts: 'report/**', allowEmptyArchive: true
    }
  }
}
