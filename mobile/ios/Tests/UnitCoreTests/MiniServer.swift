import Foundation
import Network

/// A small HTTP/1.1 server on 127.0.0.1. One request per connection; the end of the connection ends the body.
final class MiniServer {
    struct Request {
        let method: String, path: String, headers: [String: String], body: String
    }

    final class Response {
        private let connection: NWConnection
        /// The client went away.
        var onClose: (() -> Void)?

        fileprivate init(_ connection: NWConnection) { self.connection = connection }

        func head(_ status: Int, _ headers: [String: String] = [:]) {
            let lines = headers.map { "\($0): \($1)\r\n" }.joined()
            write("HTTP/1.1 \(status) X\r\nConnection: close\r\n\(lines)\r\n")
        }

        func write(_ text: String) { write(Data(text.utf8)) }
        func write(_ data: Data) { connection.send(content: data, completion: .contentProcessed { _ in }) }
        func end() { connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in }) }

        func json(_ status: Int, _ body: String, _ headers: [String: String] = [:]) {
            head(status, ["Content-Type": "application/json", "Content-Length": "\(body.utf8.count)"].merging(headers) { $1 })
            write(body)
            end()
        }

        fileprivate func watch() {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [self] _, _, complete, error in
                if complete || error != nil { onClose?() } else { watch() }
            }
        }
    }

    private let listener: NWListener
    private let queue = DispatchQueue(label: "mini-server")
    private let handle: (Request, Response) -> Void
    var port: UInt16 { listener.port!.rawValue }

    init(_ handle: @escaping (Request, Response) -> Void) throws {
        self.handle = handle
        let options = NWParameters.tcp
        options.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: options)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { [weak self] in self?.accept($0) }
        listener.start(queue: queue)
        guard ready.wait(timeout: .now() + 5) == .success else { throw URLError(.cannotConnectToHost) }
    }

    func stop() { listener.cancel() }

    private func accept(_ connection: NWConnection) {
        connection.start(queue: queue)
        read(connection, Data())
    }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [self] data, _, complete, error in
            let all = before + (data ?? Data())
            guard let split = all.range(of: Data("\r\n\r\n".utf8)) else {
                return complete || error != nil ? connection.cancel() : read(connection, all)
            }
            let lines = String(decoding: all[..<split.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
            var headers: [String: String] = [:]
            for line in lines.dropFirst() {
                let colon = line.firstIndex(of: ":")!
                headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            let body = all[split.upperBound...]
            if body.count < Int(headers["content-length"] ?? "0")!, !complete, error == nil { return read(connection, all) }
            let first = lines[0].split(separator: " ").map(String.init)
            let response = Response(connection)
            handle(Request(method: first[0], path: first[1], headers: headers, body: String(decoding: body, as: UTF8.self)), response)
            response.watch()
        }
    }
}
