package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/mutagen-io/mutagen/pkg/logging"
	"github.com/mutagen-io/mutagen/pkg/synchronization"
	"github.com/mutagen-io/mutagen/pkg/synchronization/endpoint/remote"
	"github.com/mutagen-io/mutagen/pkg/url"
)

const (
	connectLimit = 15 * time.Second
	streamPath   = "/v1/cloud/files"
	streamName   = "verboo-files"
	// Bytes written at once, each time with the whole stallLimit to be accepted.
	writeChunk = 32 << 10
	// A stream that moved something this recently is copying.
	movingFor = 5 * time.Second
)

// stallLimit is how long a connection may accept nothing before it counts as
// gone. The system alone waits many minutes for data that nobody confirms.
var stallLimit = time.Minute

// access is what the application knows about reaching a server. It is asked for
// each connection and kept nowhere.
type access struct {
	Address     string `json:"address"`
	Fingerprint string `json:"fingerprint"`
	Session     string `json:"session"`
}

// need asks the application for access to a server.
type need struct {
	Need   int    `json:"need"`
	Server string `json:"server"`
	// Rejected tells that the last session was no longer accepted.
	Rejected bool `json:"rejected,omitempty"`
}

// servers connects to customer servers with the access that the application gives.
type servers struct {
	tell    func(any)
	mu      sync.Mutex
	last    int
	waiting map[int]chan *access
	streams map[*stream]string
	closed  bool
}

func newServers(tell func(any)) *servers {
	return &servers{tell: tell, waiting: map[int]chan *access{}, streams: map[*stream]string{}}
}

func (s *servers) answer(id int, a *access) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if waiting, ok := s.waiting[id]; ok {
		waiting <- a
		delete(s.waiting, id)
	}
}

func (s *servers) close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for id, waiting := range s.waiting {
		waiting <- nil
		delete(s.waiting, id)
	}
}

// cut ends the quiet streams of a server that stopped answering, which the
// application notices sooner than they do. One that is copying goes on: it may be
// the reason why the server is slow to answer, and its own writes tell when it is
// gone. With all, nothing of the last login stays open.
func (s *servers) cut(server string, all bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for one, of := range s.streams {
		if of == server && (all || !one.copying(time.Now())) {
			_ = one.Conn.Close()
		}
	}
}

func (s *servers) access(ctx context.Context, server string, rejected bool) (*access, error) {
	waiting := make(chan *access, 1)
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, failure(errUnreachable)
	}
	s.last++
	id := s.last
	s.waiting[id] = waiting
	s.mu.Unlock()
	s.tell(need{Need: id, Server: server, Rejected: rejected})
	select {
	case a := <-waiting:
		if a == nil {
			return nil, failure(errUnreachable)
		}
		return a, nil
	case <-ctx.Done():
		s.answer(id, nil)
		return nil, ctx.Err()
	}
}

// open starts one stream with a server and sends its first line.
func (s *servers) open(ctx context.Context, server string, in request) (io.ReadWriteCloser, response, error) {
	ctx, cancel := context.WithTimeout(ctx, connectLimit)
	defer cancel()
	var out response
	for rejected := false; ; rejected = true {
		a, err := s.access(ctx, server, rejected)
		if err != nil {
			return nil, out, err
		}
		stream, status, err := connect(ctx, *a)
		if err != nil {
			return nil, out, errors.Join(failure(errUnreachable), err)
		}
		if status == http.StatusUnauthorized && !rejected {
			continue
		}
		if status != http.StatusSwitchingProtocols {
			return nil, out, errors.Join(failure(errUnreachable), fmt.Errorf("the server answered %d", status))
		}
		in.Protocol = protocol
		stream.closed = func() {
			s.mu.Lock()
			defer s.mu.Unlock()
			delete(s.streams, stream)
		}
		s.mu.Lock()
		s.streams[stream] = server
		s.mu.Unlock()
		stop := context.AfterFunc(ctx, func() { _ = stream.Close() })
		if err = writeLine(stream, in); err == nil {
			err = readLine(stream, &out)
		}
		if !stop() || err != nil {
			_ = stream.Close()
			if errors.Is(err, errLong) {
				return nil, out, err
			}
			return nil, out, errors.Join(failure(errUnreachable), err)
		}
		return stream, out, nil
	}
}

func (s *servers) ask(ctx context.Context, server string, in request) (response, error) {
	stream, out, err := s.open(ctx, server, in)
	if err == nil {
		_ = stream.Close()
	}
	return out, err
}

// Connect gives the synchronization its far end.
func (s *servers) Connect(
	ctx context.Context, logger *logging.Logger, at *url.URL, _ string, session string, version synchronization.Version,
	configuration *synchronization.Configuration, alpha bool,
) (synchronization.Endpoint, error) {
	stream, out, err := s.open(ctx, at.Host, request{Do: "sync", Directory: at.Path, Identity: at.Parameters["identity"]})
	if err != nil {
		return nil, err
	}
	if out.Error != "" {
		_ = stream.Close()
		return nil, failure(out.Error)
	}
	stop := context.AfterFunc(ctx, func() { _ = stream.Close() })
	defer stop()
	return remote.NewEndpoint(logger, stream, at.Path, session, version, configuration, alpha)
}

// stream is a connection whose first bytes may already be in a buffer.
type stream struct {
	net.Conn
	in     *bufio.Reader
	closed func()
	// writing tells that the other end did not accept everything yet, and moved
	// when it last accepted or sent something, in nanoseconds.
	writing atomic.Bool
	moved   atomic.Int64
}

func (s *stream) copying(now time.Time) bool {
	return s.writing.Load() || now.Sub(time.Unix(0, s.moved.Load())) < movingFor
}

func (s *stream) Read(p []byte) (int, error) {
	n, err := s.in.Read(p)
	if n > 0 {
		s.moved.Store(time.Now().UnixNano())
	}
	return n, err
}

// Write fails once the other end accepts nothing for stallLimit, however long
// the whole takes.
func (s *stream) Write(p []byte) (int, error) {
	s.writing.Store(true)
	defer s.writing.Store(false)
	for done := 0; ; {
		if err := s.SetWriteDeadline(time.Now().Add(stallLimit)); err != nil {
			return done, err
		}
		n, err := s.Conn.Write(p[done:min(done+writeChunk, len(p))])
		done += n
		if n > 0 {
			s.moved.Store(time.Now().UnixNano())
		}
		if err != nil {
			// A reader of this stream has to notice too.
			return done, errors.Join(err, s.Close())
		}
		if done == len(p) {
			return done, nil
		}
	}
}

func (s *stream) Close() error {
	s.closed()
	return s.Conn.Close()
}

// connect opens the stream service of a server. Its certificate is its own, so
// the hash the account gave is what identifies it.
func connect(ctx context.Context, a access) (*stream, int, error) {
	dialer := tls.Dialer{
		// A silent peer is noticed in about half a minute.
		NetDialer: &net.Dialer{KeepAliveConfig: net.KeepAliveConfig{Enable: true, Idle: 10 * time.Second, Interval: 5 * time.Second, Count: 4}},
		Config: &tls.Config{
			MinVersion: tls.VersionTLS13, InsecureSkipVerify: true, //nolint:gosec // VerifyConnection compares the exact certificate.
			VerifyConnection: func(state tls.ConnectionState) error {
				hash := sha256.Sum256(state.PeerCertificates[0].Raw)
				if hex.EncodeToString(hash[:]) != a.Fingerprint {
					return errors.New("the certificate is not the one of this server")
				}
				return nil
			},
		},
	}
	conn, err := dialer.DialContext(ctx, "tcp", a.Address)
	if err != nil {
		return nil, 0, err
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	ask, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+a.Address+streamPath, nil)
	if err != nil {
		return nil, 0, errors.Join(err, conn.Close())
	}
	ask.Header.Set("Authorization", "Bearer "+a.Session)
	ask.Header.Set("Connection", "Upgrade")
	ask.Header.Set("Upgrade", streamName)
	in := bufio.NewReader(conn)
	if err := ask.Write(conn); err != nil {
		return nil, 0, errors.Join(err, conn.Close())
	}
	answer, err := http.ReadResponse(in, ask)
	if err != nil {
		return nil, 0, errors.Join(err, conn.Close())
	}
	if answer.StatusCode != http.StatusSwitchingProtocols {
		return nil, answer.StatusCode, conn.Close()
	}
	return &stream{Conn: conn, in: in}, answer.StatusCode, nil
}
