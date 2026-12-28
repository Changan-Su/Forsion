import Security
import XCTest
@testable import UnitCore

class RegistrarCase: XCTestCase {
    let hub = FakeHub()
    let store = MemoryStore()
    let clock = TestClock()
    let env = TestEnvironment()
    var logged: [String] = []
    lazy var registrar = UnitRegistrar(env: env, http: hub, store: store, clock: clock.clock) { [unowned self] in logged.append($0) }
    lazy var tokens = CallerTokens(registrar: registrar, http: hub, clock: clock.clock) { [unowned self] in logged.append($0) }

    let offline = URLError(.notConnectedToInternet)
    let other = jwt(#"{"userId":"u2"}"#)
    var key: String { UnitIdentity.entryKey(apiBase: FakeHub.api, userId: "u1") }
}

final class RegistrarTests: RegistrarCase {
    func testRegistersAsPhoneThenGetsCallerSecret() throws {
        let first = try registrar.ensure()
        XCTAssertTrue(first.created)
        XCTAssertEqual(hub.calls.map(\.path), ["/units/\(UnitRegistrar.probeUnitId)/caller-token", "/units/register",
                                               "/units/\(first.identity.unitId)/caller-secret"])
        XCTAssertNil(hub.calls[0].headers["X-Unit-Caller-Secret"])
        XCTAssertEqual(hub.calls[1].json as? [String: String], ["kind": "phone", "platform": "ios", "name": "Test phone"])
        XCTAssertEqual(hub.calls[2].headers["X-Unit-Secret"], first.identity.deviceSecret)
        XCTAssertNotNil(store.entries[key])
        let again = try registrar.ensure()
        XCTAssertFalse(again.created)
        XCTAssertEqual(again.identity, first.identity)
        XCTAssertEqual(hub.registrations, 1)
    }

    func testFailedCallerSecretLeavesNothingBehind() {
        hub.failCallerSecret = 500
        XCTAssertEqual(code { try registrar.ensure() }, "server_500")
        hub.failCallerSecret = 404
        XCTAssertEqual(code { try registrar.ensure() }, "caller_unsupported")
        XCTAssertEqual(hub.count("DELETE", "/units/[^/]+"), 2)
        XCTAssertTrue(hub.rows.isEmpty)
        XCTAssertTrue(store.entries.isEmpty)
    }

    func testOldServerGetsNoRow() {
        hub.isOld = true
        XCTAssertEqual(code { try registrar.ensure() }, "caller_unsupported")
        XCTAssertEqual(hub.registrations, 0)
    }

    func testProbeFailures() {
        hub.down = offline
        XCTAssertEqual(code { try registrar.ensure() }, "network")
        hub.down = nil
        hub.rejectsToken = true
        XCTAssertEqual(code { try registrar.ensure() }, "server_401")
        XCTAssertEqual(hub.registrations, 0)
    }

    func testCurrentDoesNotWaitForARegistration() throws {
        let entered = expectation(description: "registering"), done = expectation(description: "registered")
        let gate = DispatchSemaphore(value: 0)
        hub.onRegister = { entered.fulfill(); gate.wait() }
        DispatchQueue.global().async { [registrar] in _ = try? registrar.ensure(); done.fulfill() }
        wait(for: [entered], timeout: 5)
        let read = expectation(description: "read")
        DispatchQueue.global().async { [registrar] in XCTAssertNil(registrar.current()); read.fulfill() }
        let result = XCTWaiter.wait(for: [read], timeout: 2)
        gate.signal()
        XCTAssertEqual(result, .completed)
        wait(for: [done], timeout: 5)
        XCTAssertNotNil(registrar.current())
    }

    func testStorageFailureDeletesTheRow() {
        store.writeFailure = KeychainError(status: errSecNotAvailable)
        XCTAssertEqual(code { try registrar.ensure() }, "storage")
        XCTAssertTrue(hub.rows.isEmpty)
    }

    /// A locked phone must not be registered a second time, nor lose its entry.
    func testUnreadableKeychainIsNotUnregistered() throws {
        let identity = try registrar.ensure().identity
        store.readFailure = KeychainError(status: errSecInteractionNotAllowed)
        XCTAssertEqual(code { try registrar.ensure() }, "network")
        XCTAssertEqual(code { try tokens.get() }, "network")
        store.readFailure = KeychainError(status: errSecMissingEntitlement)
        XCTAssertEqual(code { try registrar.ensure() }, "storage")
        XCTAssertEqual(code { try tokens.get() }, "caller_unavailable")
        store.readFailure = nil
        XCTAssertEqual(hub.registrations, 1)
        XCTAssertEqual(registrar.current(), identity)
    }

    func testMalformedEntryIsReplaced() throws {
        let first = try registrar.ensure().identity
        store.entries[key] = "garbage"
        XCTAssertNil(registrar.current())
        XCTAssertNil(store.entries[key])
        XCTAssertNotEqual(try registrar.ensure().identity.unitId, first.unitId)
    }

    func testAccountsAreSeparate() throws {
        let mine = env.token
        let first = try registrar.ensure().identity
        env.token = other
        XCTAssertNil(registrar.current())
        XCTAssertNotEqual(try registrar.ensure().identity.unitId, first.unitId)
        env.token = mine
        XCTAssertEqual(try registrar.ensure().identity, first)
        XCTAssertEqual(hub.registrations, 2)
    }

    func testNotSignedInAndNoApiBase() {
        for token in [nil, "not-a-jwt"] {
            env.token = token
            XCTAssertEqual(code { try registrar.ensure() }, "not_signed_in")
        }
        env.token = other
        env.apiBase = "http://evil.test/api"
        XCTAssertEqual(code { try registrar.ensure() }, "no_api_base")
        XCTAssertTrue(hub.calls.isEmpty)
    }

    func testForgetDeletesEntryAndRow() throws {
        let id = try registrar.ensure().identity.unitId
        store.removeFailure = KeychainError(status: errSecInteractionNotAllowed)
        XCTAssertEqual(code { try registrar.forget(remote: true) }, "storage")
        XCTAssertNotNil(hub.rows[id], "still registered here, so still on the server")
        store.removeFailure = nil
        store.readFailure = KeychainError(status: errSecInteractionNotAllowed)
        XCTAssertEqual(code { try registrar.forget(remote: true) }, "network")
        store.readFailure = nil
        XCTAssertNotNil(store.entries[key], "without the id the row could not be deleted")
        try registrar.forget(remote: true)
        XCTAssertNil(registrar.current())
        XCTAssertTrue(hub.rows.isEmpty)
    }

    /// The calls wait their turn; meanwhile somebody else may have signed in.
    func testCallsKeepTheAccountTheyWereMadeFor() throws {
        let asked = try registrar.account(), first = try registrar.ensure().identity
        env.token = other
        let second = try registrar.ensure().identity
        XCTAssertEqual(code { try registrar.ensure(asked) }, "not_signed_in")
        try registrar.forget(asked, remote: true)
        XCTAssertNil(hub.rows[first.unitId])
        XCTAssertNotNil(hub.rows[second.unitId])
        XCTAssertEqual(registrar.current(), second)
    }

    func testNames() throws {
        env.deviceName = String(repeating: "n", count: 300)
        XCTAssertEqual(try registrar.ensure().identity.name.count, UnitRegistrar.maxName)
        try registrar.forget(remote: false)
        env.deviceName = "  "
        XCTAssertEqual(try registrar.ensure().identity.name, "iPhone")
    }

    func testSecretsStayOutOfErrorsAndLog() throws {
        let identity = try registrar.ensure().identity
        _ = try tokens.get()
        hub.down = NSError(domain: "x", code: 1, userInfo: [NSLocalizedDescriptionKey: "down \(identity.deviceSecret)"])
        XCTAssertThrowsError(try registrar.rotateCallerSecret(registrar.account(), identity)) {
            XCTAssertFalse("\($0)".contains(identity.deviceSecret))
        }
        XCTAssertFalse(logged.isEmpty)
        let text = logged.joined()
        for secret in [identity.deviceSecret, identity.callerSecret, "fuc1.", env.token!] { XCTAssertFalse(text.contains(secret)) }
    }
}

final class CallerTokensTests: RegistrarCase {
    func testKeptUntilAMinuteBeforeExpiry() throws {
        let first = try tokens.get()
        XCTAssertNotNil(hub.calls.last?.headers["X-Unit-Caller-Secret"])
        XCTAssertNil(hub.calls.last?.headers["X-Unit-Secret"])
        clock.advance(539); hub.now += 539
        XCTAssertEqual(try tokens.get(), first)
        clock.advance(2); hub.now += 2
        XCTAssertNotEqual(try tokens.get(), first)
        XCTAssertEqual(hub.mints, 2)
    }

    func testWrongPhoneClock() throws {
        clock.wall += 20 * 60
        _ = try tokens.get(); _ = try tokens.get()
        XCTAssertEqual(hub.mints, 1)
        tokens.invalidate()
        hub.sendsDate = false
        clock.wall -= 80 * 60
        _ = try tokens.get()
        clock.advance(541)
        _ = try tokens.get()
        XCTAssertEqual(hub.mints, 3, "without a Date header a ticket still lasts ten minutes at most")
    }

    func testForce() throws {
        let first = try tokens.get()
        XCTAssertNotEqual(try tokens.get(force: true), first)
    }

    func testExistingOnlyNeverRegistersOrRepairs() throws {
        XCTAssertEqual(code { try tokens.get(existingOnly: true) }, "caller_unavailable")
        XCTAssertEqual(hub.registrations, 0)
        let id = try registrar.ensure().identity.unitId
        _ = try tokens.get(existingOnly: true)
        hub.rows[id] = nil
        XCTAssertEqual(code { try tokens.get(force: true, existingOnly: true) }, "caller_unavailable")
        XCTAssertEqual(hub.registrations, 1)
        XCTAssertEqual(registrar.current()?.unitId, id)
    }

    func testAccountSwitchNeverReusesATicket() throws {
        let first = try tokens.get()
        env.token = other
        XCTAssertNotEqual(try tokens.get(), first)
        XCTAssertEqual(hub.calls.last?.headers["Authorization"], "Bearer \(other)")
    }

    func testCallerSecretMismatchKeepsTheUnit() throws {
        let id = try registrar.ensure().identity.unitId
        hub.rows[id]?.callerHash = "changed"
        _ = try tokens.get()
        XCTAssertEqual(registrar.current()?.unitId, id)
        XCTAssertEqual(hub.registrations, 1)
        XCTAssertEqual(hub.count("POST", "/units/[^/]+/caller-secret"), 2)
    }

    func testBothSecretsWrongRegistersAgainAndDropsTheOldRow() throws {
        let id = try registrar.ensure().identity.unitId
        hub.rows[id]?.callerHash = "changed"
        hub.rows[id]?.secretHash = "changed"
        _ = try tokens.get()
        XCTAssertNotEqual(registrar.current()?.unitId, id)
        XCTAssertNil(hub.rows[id])
    }

    func testRegistersAgainOnceInTenMinutes() throws {
        _ = try registrar.ensure()
        hub.rows = [:]
        _ = try tokens.get()
        XCTAssertEqual(hub.registrations, 2)
        hub.rows = [:]
        XCTAssertEqual(code { try tokens.get(force: true) }, "caller_unavailable")
        XCTAssertEqual(hub.registrations, 2)
        clock.advance(UnitRegistrar.reRegisterInterval)
        _ = try tokens.get(force: true)
        XCTAssertEqual(hub.registrations, 3)
    }

    func testServerWithoutTheRoute() throws {
        hub.isOld = true
        XCTAssertEqual(code { try tokens.get() }, "caller_unsupported")
        XCTAssertEqual(hub.registrations, 0)
        hub.isOld = false
        _ = try registrar.ensure()
        hub.isOld = true
        XCTAssertEqual(code { try tokens.get() }, "caller_unsupported")
    }

    func testPassingFailuresAreNetwork() throws {
        hub.registerStatus = 503
        XCTAssertEqual(code { try tokens.get() }, "network")
        hub.registerStatus = nil
        hub.failCallerSecret = 502
        XCTAssertEqual(code { try tokens.get() }, "network")
        let id = try registrar.ensure().identity.unitId
        for status in [500, 502, 503, 504, 429] {
            hub.mintStatus = status
            XCTAssertEqual(code { try tokens.get() }, "network", "\(status)")
        }
        hub.mintStatus = nil
        hub.down = offline
        XCTAssertEqual(code { try tokens.get() }, "network")
        // while repairing
        hub.rows[id]?.callerHash = "changed"
        hub.downPath = "/units/[^/]+/caller-secret"
        XCTAssertEqual(code { try tokens.get() }, "network")
        hub.down = nil
        _ = try tokens.get()
        XCTAssertEqual(registrar.current()?.unitId, id)
    }

    func testExpiredSignInAndRefusals() throws {
        _ = try registrar.ensure()
        for (status, expected) in [(401, "auth_expired"), (400, "caller_unavailable"), (403, "caller_unavailable")] {
            hub.mintStatus = status
            XCTAssertEqual(code { try tokens.get() }, expected)
        }
        env.token = nil
        XCTAssertEqual(code { try tokens.get() }, "caller_unavailable")
    }

    func testNothingRegistersAgainAfterForget() throws {
        let account = try registrar.account()
        let stale = try registrar.ensure().identity
        _ = try tokens.get()
        try registrar.forget(remote: true)
        XCTAssertEqual(code { try tokens.get() }, "caller_unavailable", "not even with a ticket in memory")
        XCTAssertEqual(code { try registrar.reRegister(account, stale, deleteStale: false) }, "caller_unavailable")
        XCTAssertEqual(code { try registrar.rotateCallerSecret(account, stale) }, "caller_unavailable")
        XCTAssertEqual(hub.registrations, 1)
        let mine = env.token
        env.token = other
        XCTAssertNil(code { try tokens.get() }, "another account is not affected")
        env.token = mine
        XCTAssertNotEqual(try registrar.ensure().identity.unitId, stale.unitId)
        XCTAssertNil(code { try tokens.get() })
    }
}
