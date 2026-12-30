import hudson.model.Cause
import hudson.model.CauseAction
import hudson.model.FreeStyleProject
import hudson.model.ParametersDefinitionProperty
import hudson.model.Result
import hudson.model.StringParameterDefinition
import hudson.scm.NullSCM
import jenkins.branch.Branch
import jenkins.branch.BranchSource
import jenkins.model.Jenkins
import jenkins.scm.api.SCMHead
import jenkins.scm.impl.SingleSCMSource
import org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition
import org.jenkinsci.plugins.workflow.job.properties.DisableConcurrentBuildsJobProperty
import org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject

// Run in the disposable development controller's Script Console. The live test
// needs an actual multibranch parent to discover its automatic main baseline.
def jenkins = Jenkins.get()
def projectName = 'Workbench History Validation'
def capName = 'Workbench History Lookup Cap'
assert !jenkins.getItem(projectName) && !jenkins.getItem(capName) : 'Refusing to replace existing history jobs'
def failure = jenkins.getItem('Workbench - Failure')
assert failure : 'Start the local development fixture first'
if (!failure.lastCompletedBuild) {
    assert failure.scheduleBuild2(0, new CauseAction(new Cause.UserIdCause())).get().result == Result.FAILURE
}

def project = jenkins.createProject(WorkflowMultiBranchProject, projectName)
['main', 'feature'].each { name ->
    // Static heads keep this fixture independent of a Git server or checkout.
    def source = new SingleSCMSource(name, new NullSCM())
    source.id = "fixture-${name}"
    project.sourcesList.add(new BranchSource(source))
    def branch = new Branch(source.id, new SCMHead(name), new NullSCM(), [])
    def job = project.projectFactory.newInstance(branch)
    job.onCreatedFromScratch()
    project.addLoadedChild(job, name)
    job.addProperty(new ParametersDefinitionProperty(
        new StringParameterDefinition('DELAY_SECONDS', '0', 'Delay for queue and watch checks')
    ))
    job.addProperty(new DisableConcurrentBuildsJobProperty())
    job.definition = new CpsFlowDefinition('''node {
    sleep time: params.DELAY_SECONDS.toInteger(), unit: 'SECONDS'
    def number = env.BUILD_NUMBER.toInteger()
    def failure = '<failure message="fixture">failed</failure>'
    writeFile file: 'artifact.txt', text: 'History validation artifact'
    archiveArtifacts artifacts: 'artifact.txt'
    writeFile file: 'suite.xml', text: """<testsuite name="Suite" tests="3">
        <testcase classname="Example" name="intermittent">${number % 2 ? failure : ''}</testcase>
        <testcase classname="Example" name="persistent">${failure}</testcase>
        <testcase classname="Example" name="newFailure">${number >= 3 && number % 2 ? failure : ''}</testcase>
    </testsuite>"""
    junit 'suite.xml'
}''', true)
    job.save()
    (name == 'main' ? 1 : 3).times {
        assert job.scheduleBuild2(0, new CauseAction(new Cause.UserIdCause())).get().result == Result.UNSTABLE
    }
    println("Seeded ${job.fullName}")
}

// A no-op freestyle job keeps the first real run just outside the 500-run search.
def cap = jenkins.createProject(FreeStyleProject, capName)
501.times {
    assert cap.scheduleBuild2(0, new Cause.UserIdCause()).get().result == Result.SUCCESS
}
println("Seeded ${cap.lastBuild.number} builds for the history lookup limit")
