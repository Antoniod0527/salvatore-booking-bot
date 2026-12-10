import React, { useState, useEffect, useRef } from "react";
import "./App.css";
import logo from "./salvatores-logo.png";

const API_URL = process.env.REACT_APP_API_URL || "http://localhost:5000";

function App() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sessionId, setSessionId] = useState(null);
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef(null);

  // keep the newest message in view
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    setMessages([
      {
        sender: "bot",
        text: "Ciao! I'm the Salvatore's assistant 🍷 I can help you book a banquet or answer questions about the restaurant.",
      },
    ]);
  }, []);

  const sendMessage = async (e) => {
    e.preventDefault();
    if (!input.trim() || loading) return;

    const userMessage = { sender: "user", text: input.trim() };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch(`${API_URL}/api/assistant`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userMessage.text,
          sessionId: sessionId || null,
        }),
      });

      if (!res.ok) {
        throw new Error(`HTTP error! status: ${res.status}`);
      }

      if (!res.body) {
        throw new Error("No response body from server");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let botMessage = "";
      let buffer = "";
      const tempId = Date.now();

      // empty bot bubble that fills in as text streams
      setMessages((prev) => [...prev, { id: tempId, sender: "bot", text: "" }]);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const raw = decoder.decode(value, { stream: true });
        buffer += raw;

        // server sends "data: ..." lines separated by blank lines
        const events = buffer.split("\n\n");
        buffer = events.pop();

        for (const event of events) {
          if (!event.startsWith("data: ")) continue;
          const content = event.substring(6);

          if (content === "[DONE]") continue;

          if (content.startsWith('{"sessionId"')) {
            try {
              const parsed = JSON.parse(content);
              if (parsed.sessionId) setSessionId(parsed.sessionId);
            } catch (err) {
              console.error("Couldn't read session id:", err);
            }
            continue;
          }

          botMessage += content.replace(/\\n/g, "\n");
          setMessages((prev) =>
            prev.map((m) => (m.id === tempId ? { ...m, text: botMessage } : m))
          );
        }
      }

      setLoading(false);
    } catch (err) {
      console.error("Fetch/stream error:", err);
      setLoading(false);
      setMessages((prev) => [
        ...prev,
        { sender: "bot", text: "Sorry, I couldn't reach the server. Try again in a second." },
      ]);
    }
  };

  return (
    <div className="chat-container">
      <header className="chat-header">
        <img src={logo} alt="Salvatore's Italian Grill Logo" className="logo" />
        <h1>Salvatore's Banquet Assistant</h1>
      </header>

      <div className="chat-box">
        {messages.map((msg, i) => (
          <div key={i} className={`message ${msg.sender}`}>
            {msg.text}
          </div>
        ))}
        {loading && <div className="message bot typing">Typing…</div>}
        <div ref={messagesEndRef} />
      </div>

      <form className="input-area" onSubmit={sendMessage}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type your message..."
          disabled={loading}
        />
        <button type="submit" disabled={loading || !input.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}

export default App;